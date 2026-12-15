import Foundation

private let managedKeys: Set<String> = [
  "requiresignin", "allowedorgids", "ssodomainhint", "offlinegracehours"
]

func managedConfiguration(_ raw: Any?) throws -> [String: Any] {
  guard let raw else { return [:] }
  guard let dictionary = raw as? [String: Any] else {
    throw CocoaError(.propertyListReadCorrupt)
  }
  let config = dictionary.filter { managedKeys.contains($0.key.lowercased()) }
  guard config.values.allSatisfy({ $0 is String || $0 is NSNumber || $0 is [String] }) else {
    throw CocoaError(.propertyListReadCorrupt)
  }
  return config
}
