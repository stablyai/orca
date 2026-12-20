/** Row security hides a row from `FOR UPDATE` instead of raising. */
export function lockable<T>(found: T | undefined): T {
  if (!found) {
    throw Object.assign(new Error('refused by row security'), { code: '42501' })
  }
  return found
}
