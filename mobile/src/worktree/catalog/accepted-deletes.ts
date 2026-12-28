// A number, not a time, so a list that names the last delete its read came after stays the same data.
let accepted = 0
export const acceptDelete = (): number => ++accepted
export const acceptedDeletes = (): number => accepted
