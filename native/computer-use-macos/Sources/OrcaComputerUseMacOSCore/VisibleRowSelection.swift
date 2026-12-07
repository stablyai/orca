import CoreGraphics

/// Selects the rows of an AXTable/AXOutline/AXList/AXBrowser that actually intersect the visible viewport.
/// Why: an NSTableView's own AX frame spans the full document height, so clipping only against the table's
/// frame matched off-screen rows from the top of the list instead of the visible rows on screen (#56322).
public enum VisibleRowSelection {
    public static let maxFallbackRows = 20

    /// Window-local clip rect formed by intersecting the window bounds, enclosing scroll areas, and parent frame.
    public static func clipRect(
        windowSize: CGSize,
        parentFrame: CGRect?,
        scrollAreaFrames: [CGRect]
    ) -> CGRect? {
        var clip: CGRect?
        if windowSize.width > 0, windowSize.height > 0 {
            clip = CGRect(origin: .zero, size: windowSize)
        }
        for scrollAreaFrame in scrollAreaFrames where !scrollAreaFrame.isEmpty {
            clip = clip.map { $0.intersection(scrollAreaFrame) } ?? scrollAreaFrame
        }
        if let parentFrame, !parentFrame.isEmpty {
            clip = clip.map { $0.intersection(parentFrame) } ?? parentFrame
        }
        guard let clip, !clip.isEmpty else { return nil }
        return clip
    }

    /// Prefers AXVisibleRows when it yields rows inside `clipRect`; otherwise filters `allRows` by `clipRect`.
    public static func select<Row>(
        visibleRows: [Row]?,
        allRows: () -> [Row],
        clipRect: CGRect?,
        rowFrame: (Row) -> CGRect?
    ) -> [Row] {
        if let visibleRows, !visibleRows.isEmpty {
            guard let clipRect else { return visibleRows }
            let intersecting = visibleRows.filter { row in
                guard let frame = rowFrame(row), !frame.isEmpty else { return false }
                return frame.intersects(clipRect)
            }
            if !intersecting.isEmpty {
                return intersecting
            }
        }
        let rows = allRows()
        if !rows.isEmpty, let clipRect {
            let intersecting = rows.filter { row in
                guard let frame = rowFrame(row), !frame.isEmpty else { return false }
                return frame.intersects(clipRect)
            }
            if !intersecting.isEmpty {
                return intersecting
            }
        }
        if let visibleRows, !visibleRows.isEmpty {
            return Array(visibleRows.prefix(maxFallbackRows))
        }
        return Array(rows.prefix(maxFallbackRows))
    }
}
