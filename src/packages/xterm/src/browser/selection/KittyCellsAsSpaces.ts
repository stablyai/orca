import { KITTY_PLACEHOLDER } from '../../common/KittyPlaceholder';
import { IBuffer } from '../../common/buffer/Types';

const PLACEHOLDER = String.fromCodePoint(KITTY_PLACEHOLDER);

/** Reads rows like `buffer`, but with one space for each Kitty image cell. */
export function withKittyCellsAsSpaces(buffer: IBuffer): Pick<IBuffer, 'lines' | 'translateBufferLineToString'> {
  return {
    lines: buffer.lines,
    translateBufferLineToString: (row, trimRight, startCol = 0, endCol) => {
      const text = buffer.translateBufferLineToString(row, trimRight, startCol, endCol);
      const line = buffer.lines.get(row);
      if (!line || !text.includes(PLACEHOLDER)) {
        return text;
      }
      // Only marks in the placeholder's own cell are coordinates; the next cell can be a mark.
      const end = Math.min(endCol ?? line.length, trimRight ? line.getTrimmedLength() : line.length);
      let result = '';
      for (let col = startCol; col < end; col += line.getWidth(col) || 1) {
        const chars = line.getString(col) || ' ';
        result += chars.startsWith(PLACEHOLDER) ? ' ' : chars;
      }
      return result;
    }
  };
}
