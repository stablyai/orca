// Text truncates at the end, which hides what tells two hubs apart.
export function pathTail(path: string, max = 34): string {
  if (path.length <= max) {
    return path
  }
  let start = path.length - max + 1
  const separator = path.slice(start).search(/[\\/]./)
  if (separator !== -1) {
    start += separator
  }
  return `…${path.slice(start)}`
}
