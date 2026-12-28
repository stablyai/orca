/** Orca: maps the pointer to buffer columns in right-to-left rows. See BidiRow.ts. */

import type { IMouseCoordsService } from 'browser/services/Services';
import type { ITerminal } from 'browser/Types';
import type { IDisposable } from 'common/Lifecycle';
import { IBidiRow, layoutBidiRow } from './BidiRow';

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

export function installBidiMouse(core: ITerminal, service: IMouseCoordsService | undefined): IDisposable {
  if (!service) {
    return { dispose: () => {} };
  }
  const getCoords = service.getCoords;
  const getMouseReportCoords = service.getMouseReportCoords;
  let pressed: { edge: number, row: number, anchor: number } | undefined;
  service.getCoords = (event: { clientX: number, clientY: number, type?: string }, element, cols, rows, isSelection) => {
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
    // A drag that leaves the text sideways takes the rest of the line on that side.
    const selection = (core as any)._selectionService;
    const anchor = selection?._model.selectionStart as [number, number] | undefined;
    const row = core.buffer.ydisp + coords[1] - 1;
    const [segment] = bidi.segments;
    if (event.type === 'mousemove' && bidi.segments.length === 1 && anchor && anchor[1] === row && anchor[0] >= segment[2] && anchor[0] <= segment[3]) {
      if (cell[0] - 1 < segment[0]) {
        return [segment[3] + 1, coords[1]];
      }
      if (cell[0] - 1 >= segment[1]) {
        return [segment[2] + 1, coords[1]];
      }
    }
    const edge = coords[0] - 1;
    const toPosition = (at: number, inside: number): number => {
      // Right-to-left text ends at its left edge, also when the pointer is on the blank cell beside it.
      const side = bidi.segments.find(([left, right]) => at === left || at === right);
      return side ? side[at === side[0] ? 3 : 2] : positionAtEdge(bidi, at, inside);
    };
    if (event.type === 'mousemove' && pressed?.row === row && anchor?.[1] === row && anchor[0] === pressed.anchor && selection._activeSelectionMode === 0) {
      // Where two directions meet, one edge has two buffer positions. Both ends of a drag use the cells it crossed.
      if (edge === pressed.edge) {
        return [anchor[0] + 1, coords[1]];
      }
      const right = edge > pressed.edge;
      anchor[0] = pressed.anchor = toPosition(pressed.edge, right ? pressed.edge : pressed.edge - 1);
      return [toPosition(edge, right ? edge - 1 : edge) + 1, coords[1]];
    }
    const position = toPosition(edge, cell[0] - 1);
    if (event.type === 'mousedown') {
      pressed = { edge, row, anchor: position };
    }
    return [position + 1, coords[1]];
  };
  service.getMouseReportCoords = (event, element) => {
    const position = getMouseReportCoords.call(service, event, element);
    const bidi = position && bidiRowInViewport(core, position.row, core.cols);
    return position && bidi ? { ...position, col: bidi.toLogical[position.col] ?? position.col } : position;
  };
  return {
    dispose: () => {
      service.getCoords = getCoords;
      service.getMouseReportCoords = getMouseReportCoords;
    }
  };
}
