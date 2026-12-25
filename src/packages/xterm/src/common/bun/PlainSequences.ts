/**
 * Orca's Bun-only fast path; see "Bun hooks" in the package README.
 * @license MIT
 */

/** Consumes plain text and common sequences from `start`; returns the first index it left. */
export type GroundRunHandler = (data: Uint32Array, start: number, length: number, plainCsi: boolean) => number;

/** m H K A B C D G X */
const CSI_FINALS = [0x6d, 0x48, 0x4b, 0x41, 0x42, 0x43, 0x44, 0x47, 0x58];
/** ESC ( 0 and ESC ( B */
const CHARSET_IDS = [0x2830, 0x2842];

interface IHandlers {
  [ident: number]: unknown[] | undefined;
}

/** Whether xterm's own handlers are the only ones for the sequences the ground run reads. */
export function hasOnlyBuiltinHandlers(csiHandlers: IHandlers, escHandlers: IHandlers): boolean {
  return CSI_FINALS.every((final) => csiHandlers[final]?.length === 1)
    && CHARSET_IDS.every((id) => escHandlers[id]?.length === 1);
}
