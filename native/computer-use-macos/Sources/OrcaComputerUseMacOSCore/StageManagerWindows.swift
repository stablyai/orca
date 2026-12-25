import CoreGraphics
import Foundation

public enum StageManagerWindows {
    /// Read on every call, so it follows the user turning Stage Manager on or off; Macs without it skip the off-stage check.
    public static var isEnabled: Bool {
        CFPreferencesCopyAppValue("GloballyEnabled" as CFString, "com.apple.WindowManager" as CFString) as? Bool == true
    }

    /// Strip thumbnails measure about 80-250 pt, so only windows that small to CoreGraphics need their accessibility frame read.
    public static func mayBeThumbnail(_ windowServerBounds: CGRect) -> Bool {
        windowServerBounds.width <= 400 && windowServerBounds.height <= 400
    }

    /// Off stage when CoreGraphics reports a strip thumbnail well under the accessibility frame on both axes.
    public static func isOffStage(windowServerBounds: CGRect, accessibilityFrame: CGRect) -> Bool {
        windowServerBounds.width < accessibilityFrame.width * 0.8 && windowServerBounds.height < accessibilityFrame.height * 0.8
    }
}
