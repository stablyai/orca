// Shapes and helpers the C1 fake's route files share.
import { CLOUD_BOTS_WIRE_FIXTURES } from '../../shared/cloud-bots/cloud-bots-wire-fixtures'

export type Json = Record<string, unknown>

export function isJson(value: unknown): value is Json {
  return typeof value === 'object' && value !== null && !Array.isArray(value)
}

type Handler = (match: RegExpMatchArray, body: Json, url: URL) => Response
export type C1FakeRoute = [string, RegExp, Handler]

export type C1FakeContext = {
  answer: (status: number, body: unknown) => Response
  error: (status: number, code: string, message: string) => Response
  /** A mutation answered once per requestId. */
  idempotent: (key: string, body: Json, run: () => { status: number; body: unknown }) => Response
  bots: Map<string, Json>
  approval: Json
}

export const sample = (name: string): Json => {
  const value = CLOUD_BOTS_WIRE_FIXTURES[name]?.[0]
  if (!isJson(value)) {
    throw new Error(`wire fixture ${name} is not an object`)
  }
  return structuredClone(value)
}
