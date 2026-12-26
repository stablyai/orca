export function formatPaxRecord(key: string, value: string): string {
  const body = ` ${key}=${value}\n`
  const bodyBytes = Buffer.byteLength(body, 'utf8')
  let total = bodyBytes + 1
  while (String(total).length + bodyBytes !== total) {
    total = String(total).length + bodyBytes
  }
  return `${total}${body}`
}
