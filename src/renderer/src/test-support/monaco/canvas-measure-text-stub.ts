import { vi } from 'vitest'

/** happy-dom has no canvas; Monaco only measures font widths with it. Undo with vi.restoreAllMocks(). */
export function stubCanvasMeasureText(): void {
  vi.spyOn(HTMLCanvasElement.prototype, 'getContext').mockReturnValue(
    // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: Monaco reads only measureText from this stub.
    {
      measureText: (text: string) => ({ width: text.length * 7 })
    } as unknown as CanvasRenderingContext2D
  )
}
