import CoreGraphics

/// Which window in the front-to-back list decides whether a selection can be captured.
public enum DesktopWindowStack {
    /// Overlays (notch utilities, HUDs, the menu bar) sit above the normal layer and can be fully transparent while
    /// covering a large area. Only a whole-window pick may look past them: its image holds that window's pixels alone.
    public static func decides(bounds: CGRect, layer: Int, point: CGPoint, selection: CGRect?, ignoringOverlays: Bool) -> Bool {
        if ignoringOverlays, layer > 0 { return false }
        return selection.map(bounds.intersects) ?? bounds.contains(point)
    }
}
