/** Orca: maps the pointer to buffer columns in right-to-left rows. See BidiRow.ts. */

import type { IMouseCoordsService } from 'browser/services/Services';
import type { ITerminal } from 'browser/Types';
import type { IDisposable } from 'common/Lifecycle';
import { IBidiRow, invertRow, layoutBidiRow } from './BidiRow';

/** The layout of a row of the viewport, as it is drawn. */
export function bidiRowInViewport(core: ITerminal, y: number, cols: number): IBidiRow | undefined {
  const buffer = core.buffer;
  const line = buffer.lines.get(buffer.ydisp + y);
  const showCursor = core.coreService.isCursorInitialized && !core.coreService.isCursorHidden;
  return line && layoutBidiRow(line, cols, showCursor && buffer.ybase + buffer.y === buffer.ydisp + y ? Math.min(buffer.x, cols - 1) : -1, core.optionsService.rawOptions.rightAlignRtlText);
}

/** The buffer position of a screen edge, taken from the cell on one side of it. In RTL text a cell starts at its right edge. */
function positionAtEdge(bidi: IBidiRow, edge: number, cell: number): number {
  const logical = bidi.toLogical[Math.max(0, Math.min(cell, bidi.toLogical.length - 1))];
  return logical + ((edge > cell) === (bidi.rtl[logical] === 0) ? 1 : 0);
}

/** Same values as in SelectionService. */
const enum SelectionMode { NORMAL, WORD, LINE, COLUMN }

export function installBidiMouse(core: ITerminal, service: IMouseCoordsService | undefined): IDisposable {
  if (!service) {
    return { dispose: () => {} };
  }
  const getCoords = service.getCoords;
  const getMouseReportCoords = service.getMouseReportCoords;
  let pressed: { edge: number, row: number, anchor: number, layout: string } | undefined;
  service.getCoords = (event: { clientX: number, clientY: number, type?: string, detail?: number, button?: number }, element, cols, rows, isSelection) => {
    const coords = getCoords.call(service, event, element, cols, rows, isSelection);
    if (isSelection && event.type === 'mousedown') {
      pressed = undefined;
    }
    const bidi = coords && bidiRowInViewport(core, coords[1] - 1, cols);
    const cell = bidi && getCoords.call(service, event, element, cols, rows, false);
    if (!coords || !bidi || !cell) {
      return coords;
    }
    const logical = bidi.toLogical[cell[0] - 1];
    if (!isSelection) {
      return [logical + 1, coords[1]];
    }
    const selection = (core as any)._selectionService;
    // Dragging and Shift-click continue the selection there is, whatever keys are held now.
    const extending = event.type === 'mousemove' || (event.type === 'mousedown' && event.button === 0 && (event as MouseEvent).shiftKey && selection?._enabled);
    // A block selection is a rectangle on screen; its columns are mapped per row when drawn and copied.
    if (extending ? selection?._activeSelectionMode === SelectionMode.COLUMN : event.detail !== 2 && event.button !== 2 && selection?.shouldColumnSelect(event)) {
      return coords;
    }
    // Selecting a word needs the cell under the pointer, not its nearer edge.
    if (event.type === 'mousemove' ? selection?._activeSelectionMode === SelectionMode.WORD : event.type !== 'mousedown' || event.detail === 2 || event.button === 2) {
      return [logical + 1, coords[1]];
    }
    const anchor = selection?._model.selectionStart as [number, number] | undefined;
    const row = core.buffer.ydisp + coords[1] - 1;
    let edge = coords[0] - 1;
    const toPosition = (at: number, inside: number): number => {
      // Right-to-left text ends at its left edge, also when the pointer is on the blank cell beside it.
      const side = bidi.segments.find(([left, right]) => at === left || at === right);
      return side ? side[at === side[0] ? 3 : 2] : positionAtEdge(bidi, at, inside);
    };
    if (event.type === 'mousemove' && pressed?.row === row && anchor?.[1] === row && anchor[0] === pressed.anchor && pressed.layout === bidi.toLogical.join() && selection._activeSelectionMode === SelectionMode.NORMAL) {
      // A drag that leaves the text sideways takes the rest of the line on that side.
      const [segment] = bidi.segments;
      if (bidi.segments.length === 1 && pressed.edge >= segment[0] && pressed.edge <= segment[1]) {
        edge = Math.max(segment[0], Math.min(segment[1], edge));
      }
      if (edge === pressed.edge) {
        return [anchor[0] + 1, coords[1]];
      }
      // Where two directions meet, one edge has two buffer positions. Both ends of a drag use the cells it crossed.
      const right = edge > pressed.edge;
      const crossed = bidi.toLogical.slice(Math.min(edge, pressed.edge), Math.max(edge, pressed.edge));
      const position = crossed.every(x => bidi.rtl[x] === bidi.rtl[crossed[0]]) ? positionAtEdge.bind(undefined, bidi) : toPosition;
      anchor[0] = pressed.anchor = position(pressed.edge, right ? pressed.edge : pressed.edge - 1);
      return [position(edge, right ? edge - 1 : edge) + 1, coords[1]];
    }
    const position = toPosition(edge, cell[0] - 1);
    if (event.type === 'mousedown') {
      pressed = { edge, row, anchor: position, layout: bidi.toLogical.join() };
    }
    return [position + 1, coords[1]];
  };
  service.getMouseReportCoords = (event, element) => {
    const position = getMouseReportCoords.call(service, event, element);
    const bidi = position && bidiRowInViewport(core, position.row, core.cols);
    const col = position && bidi?.toLogical[position.col];
    if (!position || col === undefined) {
      return position;
    }
    const { cell, canvas } = (core as any)._renderService.dimensions.css;
    return { ...position, col, x: Math.max(0, Math.min(canvas.width - 1, Math.floor(position.x + (col - position.col) * cell.width))) };
  };
  const renderService = (core as any)._renderService;
  if (renderService) {
    renderService.screenSpan = (y: number, start: number, end: number): [number, number] | undefined => {
      const bidi = bidiRowInViewport(core, y, core.cols);
      const columns = bidi && Array.from(invertRow(bidi).slice(start, end));
      return columns?.length ? [Math.min(...columns), Math.max(...columns) + 1] : undefined;
    };
  }
  const selectionService = (core as any)._selectionService;
  // A block over reordered rows means other cells once the mapping comes or goes.
  const clearReorderedBlock = (): void => {
    const [start, end] = [selectionService._model.finalSelectionStart, selectionService._model.finalSelectionEnd];
    if (selectionService._activeSelectionMode !== SelectionMode.COLUMN || !start || !end) {
      return;
    }
    for (let row = start[1]; row <= end[1]; row++) {
      if (selectionService.blockColumns(row, 0, 1)) {
        selectionService.clearSelection();
        return;
      }
    }
  };
  if (selectionService) {
    selectionService.blockColumns = (row: number, start: number, end: number): number[] | undefined => {
      const bidi = bidiRowInViewport(core, row - core.buffer.ydisp, core.cols);
      return bidi && Array.from(bidi.toLogical.slice(start, end)).sort((a, b) => a - b);
    };
    clearReorderedBlock();
  }
  return {
    dispose: () => {
      if (renderService) {
        renderService.screenSpan = undefined;
      }
      if (selectionService) {
        clearReorderedBlock();
        selectionService.blockColumns = undefined;
      }
      service.getCoords = getCoords;
      service.getMouseReportCoords = getMouseReportCoords;
    }
  };
}
