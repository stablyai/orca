import { createHash, randomBytes, timingSafeEqual } from 'node:crypto'
import { z } from 'zod'

export const token = () => randomBytes(32).toString('base64url')
export const hash = (value: string) => createHash('sha256').update(value).digest('base64url')
export const equal = (a: string, b: string) =>
  timingSafeEqual(Buffer.from(hash(a)), Buffer.from(hash(b)))
export const str = z.string().min(1).max(2048)

export const fail = (error: string, status: 400 | 401 | 403 | 429 | 501 | 503 = 400): Response => {
  console.info(`relay-auth: reject_${error}`)
  return Response.json({ error }, { status, headers: { 'Cache-Control': 'no-store' } })
}
export const audit = (reason: string) => console.info(`relay-auth: ${reason}`)
