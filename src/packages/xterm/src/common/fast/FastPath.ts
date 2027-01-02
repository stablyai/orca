/**
 * Orca's fast path for headless terminals; see "Fast path" in the package README.
 * @license MIT
 */

export let isFastPathOn = false;

/** 32-bit signed integer hint; mapped to Bun AOT's `int32` in typed headless source. */
export type Int32 = number;

/** Applies to every terminal in this process from its next write. */
export function setFastPath(on: boolean): void {
  isFastPathOn = on;
}

/** Consumes plain text and common sequences from `start`; returns the first index it left. */
export type GroundRunHandler = (data: Uint32Array, start: number, length: number) => number;
