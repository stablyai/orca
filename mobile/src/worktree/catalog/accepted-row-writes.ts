// A number, not a time, so a list that names the last write its read came after stays the same data.
let accepted = 0
export const acceptRowWrite = (): number => ++accepted
export const acceptedRowWrites = (): number => accepted
