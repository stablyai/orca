import CoreGraphics
@testable import OrcaComputerUseMacOSCore
import XCTest

final class VisibleRowSelectionTests: XCTestCase {
    func testClipsFullDocumentTableToEnclosingScrollAreaInsteadOfReturningOldTopRows() {
        // Reproduces #56322: NSTableView document frame spans all 50 rows while the scroll area shows only rows 40..49.
        let windowSize = CGSize(width: 420, height: 760)
        let scrollAreaFrame = CGRect(x: 0, y: 52, width: 420, height: 620)
        let tableFrame = CGRect(x: 0, y: -2328, width: 420, height: 3000)
        let clip = VisibleRowSelection.clipRect(
            windowSize: windowSize,
            parentFrame: tableFrame,
            scrollAreaFrames: [scrollAreaFrame]
        )
        XCTAssertEqual(clip, scrollAreaFrame)

        let rows = Array(0..<50)
        let rowFrames: [Int: CGRect] = Dictionary(uniqueKeysWithValues: rows.map { index in
            (index, CGRect(x: 0, y: -2328 + CGFloat(index) * 60, width: 420, height: 60))
        })

        let selected = VisibleRowSelection.select(
            visibleRows: nil,
            allRows: { rows },
            clipRect: clip,
            rowFrame: { rowFrames[$0] }
        )
        XCTAssertEqual(selected, Array(39..<50))
    }

    func testPrefersAXVisibleRowsWithoutLoadingFullRowList() {
        let clip = CGRect(x: 0, y: 0, width: 400, height: 600)
        var loadedAll = false
        let selected = VisibleRowSelection.select(
            visibleRows: ["msg-98", "msg-99"],
            allRows: {
                loadedAll = true
                return ["msg-0", "msg-1", "msg-98", "msg-99"]
            },
            clipRect: clip,
            rowFrame: { _ in CGRect(x: 0, y: 500, width: 400, height: 40) }
        )
        XCTAssertEqual(selected, ["msg-98", "msg-99"])
        XCTAssertFalse(loadedAll)
    }

    func testFallsBackToAllRowsWhenAXVisibleRowsAreStaleOffscreen() {
        let clip = CGRect(x: 0, y: 50, width: 400, height: 500)
        let frames: [String: CGRect] = [
            "stale-old": CGRect(x: 0, y: -400, width: 400, height: 40),
            "fresh-bottom": CGRect(x: 0, y: 480, width: 400, height: 40),
        ]
        let selected = VisibleRowSelection.select(
            visibleRows: ["stale-old"],
            allRows: { ["stale-old", "fresh-bottom"] },
            clipRect: clip,
            rowFrame: { frames[$0] }
        )
        XCTAssertEqual(selected, ["fresh-bottom"])
    }

    func testDoesNotSilentlyTruncateViewportVisibleRowsAtFallbackCap() {
        let clip = CGRect(x: 0, y: 0, width: 400, height: 900)
        let rows = Array(0..<28)
        let selected = VisibleRowSelection.select(
            visibleRows: rows,
            allRows: { rows },
            clipRect: clip,
            rowFrame: { index in CGRect(x: 0, y: CGFloat(index) * 30, width: 400, height: 30) }
        )
        XCTAssertEqual(selected.count, 28)
        XCTAssertEqual(selected.last, 27)
    }

    func testCapsUnclippedFallbackWhenFramesAreUnavailable() {
        let rows = Array(0..<50)
        let selected = VisibleRowSelection.select(
            visibleRows: nil,
            allRows: { rows },
            clipRect: CGRect(x: 0, y: 0, width: 400, height: 600),
            rowFrame: { _ in nil }
        )
        XCTAssertEqual(selected, Array(0..<VisibleRowSelection.maxFallbackRows))
    }
}
