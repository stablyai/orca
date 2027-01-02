import CryptoKit
import ExpoModulesCore
import Foundation
import LocalAuthentication
import Security

private enum LoginError: Error { case unavailable, rejected }
private let algorithm = "ecdsa-sha2-nistp256"

private func field(_ bytes: Data) -> Data {
  var count = UInt32(bytes.count).bigEndian
  return withUnsafeBytes(of: &count) { Data($0) } + bytes
}

private func field(_ text: String) -> Data { field(Data(text.utf8)) }

private func faceID() throws -> LAContext {
  let context = LAContext()
  context.localizedFallbackTitle = ""
  context.touchIDAuthenticationAllowableReuseDuration = 0
  guard SecureEnclave.isAvailable,
        context.canEvaluatePolicy(.deviceOwnerAuthenticationWithBiometrics, error: nil),
        context.biometryType == .faceID else { throw LoginError.unavailable }
  return context
}

private struct Challenge: Record {
  @Field var session: String = ""
  @Field var hostSignature: String = ""
  @Field var hostbound: Bool = false
  @Field var destination: String = ""
  @Field var publicKey: String = ""
  @Field var expiresAt: Double = 0

  func checkDeadline() throws {
    let remaining = expiresAt - Date().timeIntervalSince1970 * 1000
    guard remaining > 0, remaining <= 90_000 else { throw LoginError.rejected }
  }
}

private struct Enrollment: Codable {
  let destination: String
  let host: Data
  let user: Data
  let sealedKey: Data

  var visible: [String: String] {
    ["destination": destination, "hostKey": host.base64EncodedString(),
     "publicKey": user.base64EncodedString(),
     "fingerprint": "SHA256:" + Data(SHA256.hash(data: host)).base64EncodedString()
       .replacingOccurrences(of: "=", with: "")]
  }

  init(destination: String, hostKey: String) throws {
    guard destination.utf8.count <= 320,
          destination.range(of: #"^[a-zA-Z_][a-zA-Z0-9._-]{0,62}@[a-zA-Z0-9][a-zA-Z0-9.-]{0,252}(:[1-9][0-9]{0,4})?\z"#,
                            options: .regularExpression) != nil,
          let host = Data(base64Encoded: hostKey), host.count == 51,
          field("ssh-ed25519") + field(Data(host.suffix(32))) == host,
          let access = SecAccessControlCreateWithFlags(nil, kSecAttrAccessibleWhenPasscodeSetThisDeviceOnly,
                                                      [.privateKeyUsage, .biometryCurrentSet], nil)
    else { throw LoginError.rejected }
    let context = try faceID()
    defer { context.invalidate() }
    let key = try SecureEnclave.P256.Signing.PrivateKey(
      compactRepresentable: false, accessControl: access, authenticationContext: context)
    self.destination = destination
    self.host = host
    user = field(algorithm) + field("nistp256") + field(key.publicKey.x963Representation)
    sealedKey = key.dataRepresentation
  }

  // Reconstruct RFC 4252 userauth locally. The desktop never supplies bytes to sign.
  func userAuth(_ challenge: Challenge) throws -> Data {
    try challenge.checkDeadline()
    guard challenge.destination == destination, challenge.publicKey == user.base64EncodedString(),
          let account = destination.split(separator: "@").first,
          let session = Data(base64Encoded: challenge.session), [32, 48, 64].contains(session.count),
          let signature = Data(base64Encoded: challenge.hostSignature), signature.count == 64
    else { throw LoginError.rejected }
    let server = try Curve25519.Signing.PublicKey(rawRepresentation: host.suffix(32))
    guard server.isValidSignature(signature, for: session) else { throw LoginError.rejected }
    var auth = field(session) + Data([50]) + field(String(account)) + field("ssh-connection")
    auth += field(challenge.hostbound ? "publickey-hostbound-v00@openssh.com" : "publickey")
    auth += Data([1]) + field(algorithm) + field(user)
    if challenge.hostbound { auth += field(host) }
    return auth
  }
}

private struct PhoneKeychain {
  let query: [String: Any]

  init(_ binding: String) throws {
    guard !binding.isEmpty, binding.utf8.count <= 256 else { throw LoginError.unavailable }
    query = [
      kSecClass as String: kSecClassGenericPassword,
      kSecAttrService as String: "dev.orca.phone-ssh.v1",
      kSecAttrAccount as String: binding,
      kSecAttrSynchronizable as String: false
    ]
  }

  func load() throws -> Enrollment? {
    var request = query
    request[kSecReturnData as String] = true
    var item: CFTypeRef?
    let status = SecItemCopyMatching(request as CFDictionary, &item)
    if status == errSecItemNotFound { return nil }
    guard status == errSecSuccess, let bytes = item as? Data, bytes.count <= 8192
    else { throw LoginError.unavailable }
    return try JSONDecoder().decode(Enrollment.self, from: bytes)
  }

  func save(_ enrollment: Enrollment) throws {
    var item = query
    item[kSecValueData as String] = try JSONEncoder().encode(enrollment)
    item[kSecAttrAccessible as String] = kSecAttrAccessibleWhenPasscodeSetThisDeviceOnly
    guard SecItemAdd(item as CFDictionary, nil) == errSecSuccess else { throw LoginError.unavailable }
  }

  func remove() throws {
    let status = SecItemDelete(query as CFDictionary)
    guard status == errSecSuccess || status == errSecItemNotFound else { throw LoginError.unavailable }
  }
}

public class OrcaPhoneSshModule: Module {
  public func definition() -> ModuleDefinition {
    Name("OrcaPhoneSsh")

    AsyncFunction("load") { (binding: String) throws -> [String: String]? in
      try PhoneKeychain(binding).load()?.visible
    }
    AsyncFunction("enroll") { (binding: String, destination: String, hostKey: String) throws -> [String: String] in
      let record = try Enrollment(destination: destination, hostKey: hostKey)
      try PhoneKeychain(binding).save(record)
      return record.visible
    }
    AsyncFunction("remove") { (binding: String) throws in
      try PhoneKeychain(binding).remove()
    }
    AsyncFunction("verify") { (binding: String, challenge: Challenge) throws in
      guard let record = try PhoneKeychain(binding).load() else { throw LoginError.unavailable }
      _ = try record.userAuth(challenge)
    }
    AsyncFunction("approve") { (binding: String, challenge: Challenge, reason: String) throws -> String in
      let store = try PhoneKeychain(binding)
      guard let record = try store.load() else { throw LoginError.unavailable }
      let payload = try record.userAuth(challenge)
      let context = try faceID()
      defer { context.invalidate() }
      guard reason.contains(record.destination) else { throw LoginError.rejected }
      context.localizedReason = reason
      let key = try SecureEnclave.P256.Signing.PrivateKey(
        dataRepresentation: record.sealedKey, authenticationContext: context)
      let signature = try key.signature(for: payload)
      try challenge.checkDeadline()
      guard try store.load()?.sealedKey == record.sealedKey else { throw LoginError.rejected }
      return signature.rawRepresentation.base64EncodedString()
    }
  }
}
