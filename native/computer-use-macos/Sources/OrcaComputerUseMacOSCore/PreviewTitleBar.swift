import CoreGraphics

/// The native title bar a live preview may leave out: the strip above a window's content that holds only its window buttons.
public enum PreviewTitleBar {
    /// macOS draws standalone title bars 22 to 40 points tall; any other gap is a custom or unified layout.
    static let heights: ClosedRange<CGFloat> = 22...40

    /// Points to trim from the top of the window, or 0 when no title bar separates cleanly from the content.
    /// Frames are in the same screen coordinates; `content` is every other child of the window, toolbars and tab strips included.
    public static func height(window: CGRect, buttons: [CGRect], content: [CGRect]) -> CGFloat {
        guard !buttons.isEmpty, let contentTop = content.map(\.minY).min() else {
            return 0
        }
        let height = contentTop - window.minY
        // Unified, full-bleed and tabbed layouts put content beside the buttons, so nothing may be trimmed there.
        guard heights.contains(height), buttons.allSatisfy({ $0.minY >= window.minY && $0.maxY <= contentTop }) else {
            return 0
        }
        return height
    }
}
