import CoreFoundation
import Darwin
import Foundation

enum ProtocolFailure: Error { case invalid, closed, deadline, identity }

enum AnchorMode: String {
    case shell, login

    init(_ value: Any?) throws {
        guard let name = value as? String, let mode = AnchorMode(rawValue: name) else {
            throw ProtocolFailure.invalid
        }
        self = mode
    }

    var native: wl_anchor_mode { self == .shell ? WL_ANCHOR_SHELL : WL_ANCHOR_LOGIN }
}

private var receivedBytes = 0
private var sentBytes = 0

enum Wire {
    static let version = 2
    static let frameLimit = 65_536
    static let bodyLimit = 32_768
    static let waitLimit = 60_000
    static let resultLimit = frameLimit - 1024
    static let totalLimit = 16 * 1_024 * 1_024
    static let identifierSchema: [String: Any] = [
        "type": "string", "minLength": 1, "maxLength": 128, "pattern": "^[!-~]+(?![\\s\\S])",
    ]

    static func cancels(_ value: Any?, pendingID: Any?) -> Bool {
        guard let params = value as? [String: Any], let pendingID else { return false }
        do {
            try keys(params, ["requestId"], optional: ["reason", "_meta"])
            if let reason = params["reason"], !(reason is String) { return false }
            if let metadata = params["_meta"], !(metadata is [String: Any]) { return false }
            if let pending = pendingID as? String {
                return try identifier(params["requestId"]) == pending
            }
            return try integer(params["requestId"]) == integer(pendingID)
        } catch { return false }
    }

    static func decode(_ data: Data) throws -> [String: Any] {
        guard !data.isEmpty, data.count <= frameLimit else { throw ProtocolFailure.invalid }
        var scanner = JSONStructure(bytes: Array(data))
        try scanner.validate()
        guard let value = try JSONSerialization.jsonObject(with: data) as? [String: Any] else {
            throw ProtocolFailure.invalid
        }
        return value
    }

    static func encode(_ value: [String: Any]) throws -> Data {
        let data = try JSONSerialization.data(withJSONObject: value, options: [.sortedKeys, .withoutEscapingSlashes])
        guard data.count < frameLimit else { throw ProtocolFailure.invalid }
        return data + Data([10])
    }

    static func validateHostResult(_ result: [String: Any]) throws {
        _ = try boolean(result["ok"])
        let data = try JSONSerialization.data(withJSONObject: result, options: [.sortedKeys, .withoutEscapingSlashes])
        guard data.count <= resultLimit else { throw ProtocolFailure.invalid }
    }

    static func mcpToolReply(id: Any, result: [String: Any]) throws -> [String: Any] {
        try validateHostResult(result)
        let ok = try boolean(result["ok"])
        return ["jsonrpc": "2.0", "id": id, "result": [
            "content": [["type": "text", "text": "Inspect structuredContent for the lifecycle result."]],
            "structuredContent": result, "isError": !ok,
        ]]
    }

    static func keys(_ value: [String: Any], _ required: Set<String>, optional: Set<String> = []) throws {
        let actual = Set(value.keys)
        guard required.isSubset(of: actual), actual.isSubset(of: required.union(optional)) else {
            throw ProtocolFailure.invalid
        }
    }

    static func integer(_ value: Any?, minimum: Int = 0, maximum: Int = Int(Int32.max)) throws -> Int {
        guard let number = value as? NSNumber, CFGetTypeID(number) != CFBooleanGetTypeID(),
              number.doubleValue.isFinite, number.doubleValue.rounded() == number.doubleValue,
              number.doubleValue >= Double(minimum), number.doubleValue <= Double(maximum)
        else { throw ProtocolFailure.invalid }
        return number.intValue
    }

    static func boolean(_ value: Any?) throws -> Bool {
        guard let number = value as? NSNumber, CFGetTypeID(number) == CFBooleanGetTypeID() else {
            throw ProtocolFailure.invalid
        }
        return number.boolValue
    }

    static func identifier(_ value: Any?) throws -> String {
        guard let string = value as? String, !string.isEmpty, string.utf8.count <= 128,
              string.utf8.allSatisfy({ (33 ... 126).contains($0) }) else {
            throw ProtocolFailure.invalid
        }
        return string
    }

    static func text(_ value: Any?) throws -> String {
        guard let string = value as? String, string.utf8.count <= bodyLimit,
              !string.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty else {
            throw ProtocolFailure.invalid
        }
        return string
    }

    static func path(_ value: Any?) throws -> String {
        guard let string = value as? String, string.hasPrefix("/"), string.utf8.count < 4096,
              !string.utf8.contains(0) else { throw ProtocolFailure.invalid }
        return string
    }

    static func nonce(_ value: Any?) throws -> String {
        guard let string = value as? String, string.utf8.count == 64,
              string.utf8.allSatisfy({ (48 ... 57).contains($0) || (97 ... 102).contains($0) }) else {
            throw ProtocolFailure.invalid
        }
        return string
    }

    static func freshNonce() throws -> String {
        var bytes = [UInt8](repeating: 0, count: 32)
        guard wl_random_bytes(&bytes, bytes.count) else { throw ProtocolFailure.identity }
        return bytes.map { String(format: "%02x", $0) }.joined()
    }
}

private struct JSONStructure {
    let bytes: [UInt8]
    var position = 0

    mutating func validate() throws {
        try value(depth: 0)
        whitespace()
        guard position == bytes.count else { throw ProtocolFailure.invalid }
    }

    mutating func whitespace() {
        while position < bytes.count, [9, 10, 13, 32].contains(bytes[position]) { position += 1 }
    }

    mutating func consume(_ byte: UInt8) throws {
        whitespace()
        guard position < bytes.count, bytes[position] == byte else { throw ProtocolFailure.invalid }
        position += 1
    }

    mutating func string() throws -> String {
        whitespace()
        let start = position
        try consume(34)
        while position < bytes.count {
            let byte = bytes[position]
            position += 1
            if byte == 34 {
                guard let value = try JSONSerialization.jsonObject(
                    with: Data(bytes[start ..< position]), options: [.fragmentsAllowed]
                ) as? String else { throw ProtocolFailure.invalid }
                return value
            }
            if byte == 92 { position += 1 }
            else if byte < 32 { throw ProtocolFailure.invalid }
        }
        throw ProtocolFailure.invalid
    }

    mutating func value(depth: Int) throws {
        whitespace()
        guard depth <= 16, position < bytes.count else { throw ProtocolFailure.invalid }
        switch bytes[position] {
        case 34: _ = try string()
        case 123:
            position += 1
            whitespace()
            if position < bytes.count, bytes[position] == 125 { position += 1; return }
            var keys = Set<String>()
            while true {
                let key = try string()
                guard keys.insert(key).inserted, keys.count <= 128 else { throw ProtocolFailure.invalid }
                try consume(58)
                try value(depth: depth + 1)
                whitespace()
                guard position < bytes.count else { throw ProtocolFailure.invalid }
                if bytes[position] == 125 { position += 1; return }
                try consume(44)
            }
        case 91:
            position += 1
            whitespace()
            if position < bytes.count, bytes[position] == 93 { position += 1; return }
            var count = 0
            while true {
                count += 1
                guard count <= 128 else { throw ProtocolFailure.invalid }
                try value(depth: depth + 1)
                whitespace()
                guard position < bytes.count else { throw ProtocolFailure.invalid }
                if bytes[position] == 93 { position += 1; return }
                try consume(44)
            }
        default:
            let start = position
            while position < bytes.count, ![9, 10, 13, 32, 44, 93, 125].contains(bytes[position]) {
                position += 1
            }
            guard position > start else { throw ProtocolFailure.invalid }
            _ = try JSONSerialization.jsonObject(with: Data(bytes[start ..< position]), options: [.fragmentsAllowed])
        }
    }
}

struct LifecycleCall {
    let operation: String
    let requestID: String
    let outcome: String?
    let body: String?
    let question: String?
    let questionID: String?
    let waitMS: Int?

    init(operation: String, arguments: [String: Any]) throws {
        self.operation = operation
        switch operation {
        case "worker_done":
            try Wire.keys(arguments, ["requestId", "outcome", "body"])
            guard let outcome = arguments["outcome"] as? String, ["succeeded", "failed"].contains(outcome) else {
                throw ProtocolFailure.invalid
            }
            _ = try Wire.text(arguments["body"])
        case "receipt", "heartbeat":
            try Wire.keys(arguments, ["requestId"])
        case "check":
            try Wire.keys(arguments, ["requestId"], optional: ["waitMs"])
        case "ask":
            try Wire.keys(arguments, ["requestId", "question"])
            _ = try Wire.text(arguments["question"])
        case "ask_resume":
            try Wire.keys(arguments, ["requestId", "questionId"], optional: ["waitMs"])
            _ = try Wire.identifier(arguments["questionId"])
        default: throw ProtocolFailure.invalid
        }
        requestID = try Wire.identifier(arguments["requestId"])
        outcome = arguments["outcome"] as? String
        body = arguments["body"] as? String
        question = arguments["question"] as? String
        questionID = arguments["questionId"] as? String
        waitMS = try arguments["waitMs"].map { try Wire.integer($0, maximum: Wire.waitLimit) }
    }

    var fields: [String: Any] {
        var result: [String: Any] = ["operation": operation, "requestId": requestID]
        if let outcome { result["outcome"] = outcome }
        if let body { result["body"] = body }
        if let question { result["question"] = question }
        if let questionID { result["questionId"] = questionID }
        if let waitMS { result["waitMs"] = waitMS }
        return result
    }
}

final class Lines {
    private var buffer = Data()
    private var unfinishedBytes = 0

    var hasBytes: Bool { !buffer.isEmpty }
    var hasLine: Bool { buffer.contains(10) }

    func read(_ fd: Int32) throws {
        var bytes = [UInt8](repeating: 0, count: 4096)
        let count = Darwin.read(fd, &bytes, bytes.count)
        if count == 0 { throw ProtocolFailure.closed }
        if count < 0 {
            if errno == EAGAIN || errno == EINTR { return }
            throw ProtocolFailure.closed
        }
        try append(Data(bytes.prefix(count)))
    }

    func append(_ bytes: Data) throws {
        receivedBytes += bytes.count
        guard receivedBytes <= Wire.totalLimit else { throw ProtocolFailure.invalid }
        for byte in bytes {
            unfinishedBytes += 1
            guard unfinishedBytes <= Wire.frameLimit else { throw ProtocolFailure.invalid }
            if byte == 10 { unfinishedBytes = 0 }
        }
        buffer.append(bytes)
    }

    func take(exclusive: Bool = false) throws -> [String: Any]? {
        guard let end = buffer.firstIndex(of: 10) else { return nil }
        let data = Data(buffer[..<end])
        buffer.removeSubrange(...end)
        guard !exclusive || buffer.isEmpty else { throw ProtocolFailure.invalid }
        return try Wire.decode(data)
    }
}

func now() -> Double { ProcessInfo.processInfo.systemUptime }

func writeFrame(_ fd: Int32, _ value: [String: Any], deadline: Double = now() + 3) throws {
    let bytes = try Wire.encode(value)
    sentBytes += bytes.count
    guard sentBytes <= Wire.totalLimit else { throw ProtocolFailure.invalid }
    try bytes.withUnsafeBytes { raw in
        var offset = 0
        while offset < bytes.count {
            guard now() < deadline else { throw ProtocolFailure.deadline }
            let count = Darwin.write(fd, raw.baseAddress!.advanced(by: offset), bytes.count - offset)
            if count > 0 { offset += count; continue }
            guard count < 0, errno == EAGAIN || errno == EINTR else { throw ProtocolFailure.closed }
            var descriptor = pollfd(fd: fd, events: Int16(POLLOUT), revents: 0)
            if poll(&descriptor, 1, 50) < 0, errno != EINTR { throw ProtocolFailure.closed }
        }
    }
}

func waitFrame(_ fd: Int32, reader: Lines, deadline: Double) throws -> [String: Any] {
    while now() < deadline {
        if let frame = try reader.take(exclusive: true) { return frame }
        var descriptor = pollfd(fd: fd, events: Int16(POLLIN), revents: 0)
        let result = poll(&descriptor, 1, 50)
        if result < 0, errno != EINTR { throw ProtocolFailure.closed }
        if descriptor.revents != 0 { try reader.read(fd) }
    }
    throw ProtocolFailure.deadline
}

func handshake(_ value: [String: Any], type: String, sequence: Int,
               client: String? = nil, server: String? = nil) throws -> (String, String?) {
    try Wire.keys(value, server == nil && type == "hello" ? ["v", "type", "seq", "clientNonce"] :
        ["v", "type", "seq", "clientNonce", "serverNonce"])
    guard try Wire.integer(value["v"]) == Wire.version, value["type"] as? String == type,
          try Wire.integer(value["seq"]) == sequence else { throw ProtocolFailure.invalid }
    let clientValue = try Wire.nonce(value["clientNonce"])
    let serverValue = type == "hello" ? nil : try Wire.nonce(value["serverNonce"])
    guard client == nil || clientValue == client, server == nil || serverValue == server else {
        throw ProtocolFailure.identity
    }
    return (clientValue, serverValue)
}

func handshakeFrame(_ type: String, _ sequence: Int, _ client: String, _ server: String? = nil) -> [String: Any] {
    var frame: [String: Any] = ["v": Wire.version, "type": type, "seq": sequence, "clientNonce": client]
    if let server { frame["serverNonce"] = server }
    return frame
}
