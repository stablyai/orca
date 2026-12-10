// The gate's locked state, readable outside React: the terminal send path and native sheets have
// to refuse work while the overlay is up, and a View overlay alone cannot stop a focused field.
let locked = false

export function isAppLockLocked(): boolean {
  return locked
}

export function setAppLockLocked(next: boolean): void {
  locked = next
}
