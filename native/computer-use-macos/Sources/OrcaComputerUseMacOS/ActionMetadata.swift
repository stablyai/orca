import Foundation
import OrcaComputerUseMacOSCore

func actionMetadata(
    path: String,
    actionName: String? = nil,
    fallbackReason: String? = nil,
    verification: [String: Any]? = nil,
    scrollPosition: ScrollPositionReport? = nil
) -> [String: Any] {
    var metadata: [String: Any] = [
        "path": path,
        "actionName": jsonNullable(actionName),
        "fallbackReason": jsonNullable(fallbackReason),
    ]
    if let verification {
        metadata["verification"] = verification
    }
    if let scrollPosition {
        metadata["scrollPosition"] = [
            "axis": scrollPosition.axis.rawValue,
            "before": scrollPosition.before,
            "after": scrollPosition.after,
        ]
    }
    return metadata
}

// Why: results never repeat the written text or field contents, so --value-stdin / --text-stdin secrets stay out of transcripts.
func verifiedAction(property: String) -> [String: Any] {
    ["state": "verified", "property": property]
}

func unverifiedAction(reason: String, actualPreview: String? = nil) -> [String: Any] {
    [
        "state": "unverified",
        "reason": reason,
        "actualPreview": jsonNullable(actualPreview),
    ]
}

func jsonNullable<T>(_ value: T?) -> Any {
    value ?? NSNull()
}
