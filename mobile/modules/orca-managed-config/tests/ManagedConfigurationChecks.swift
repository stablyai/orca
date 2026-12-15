import Foundation

// swiftc ios/ManagedConfiguration.swift tests/ManagedConfigurationChecks.swift -o /tmp/orca-mdm && /tmp/orca-mdm
@main
struct ManagedConfigurationChecks {
  static func main() throws {
    let unmanaged = try managedConfiguration(nil)
    precondition(unmanaged.isEmpty)
    let managed = try managedConfiguration([
      "RequireSignIn": true, "allowedOrgIds": ["org_a"], "offlineGraceHours": 12,
      "unrelatedManagedKey": "private"
    ])
    precondition(managed["RequireSignIn"] as? Bool == true)
    precondition(managed["allowedOrgIds"] as? [String] == ["org_a"])
    precondition(managed["offlineGraceHours"] as? Int == 12)
    precondition(managed["unrelatedManagedKey"] == nil)
    for malformed: Any in ["bad", ["allowedOrgIds": ["org_a", 1]]] {
      do {
        _ = try managedConfiguration(malformed)
        fatalError("Malformed MDM must not resolve to an unmanaged device")
      } catch CocoaError.propertyListReadCorrupt {}
    }
  }
}
