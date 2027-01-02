/** Null only when neither side recorded a cost; a recorded $0 stays $0. */
export function addOmpCost(left: number | null, right: number | null): number | null {
  if (left === null && right === null) {
    return null
  }
  return (left ?? 0) + (right ?? 0)
}
