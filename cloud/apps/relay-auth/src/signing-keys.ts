import { randomUUID } from 'node:crypto'
import { existsSync, readFileSync, renameSync, rmSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import {
  calculateJwkThumbprint,
  exportJWK,
  exportPKCS8,
  generateKeyPair,
  importPKCS8,
  importSPKI
} from 'jose'

/** The ES256 key relay tokens are signed with (created once in dataDir unless given), and the JWKS. */
export async function loadSigningKeys(
  dataDir: string,
  signingKey: string | undefined,
  previousPublicKey: string | undefined
) {
  const keyPath = join(dataDir, 'signing-key.pem')
  let pem = signingKey
  if (!pem) {
    if (!existsSync(keyPath)) {
      const pair = await generateKeyPair('ES256', { extractable: true })
      const temporary = join(dataDir, `.signing-key-${randomUUID()}.tmp`)
      try {
        writeFileSync(temporary, await exportPKCS8(pair.privateKey), { mode: 0o600, flag: 'wx' })
        renameSync(temporary, keyPath)
      } finally {
        rmSync(temporary, { force: true })
      }
    }
    pem = readFileSync(keyPath, 'utf8')
  }
  const privateKey = await importPKCS8(pem, 'ES256', { extractable: true })
  const privateJwk = await exportJWK(privateKey)
  const { d: _d, ...publicJwk } = privateJwk
  const kid = await calculateJwkThumbprint(publicJwk)
  const keys = [{ ...publicJwk, kid, alg: 'ES256', use: 'sig' }]
  if (previousPublicKey) {
    const previous = await exportJWK(
      await importSPKI(previousPublicKey, 'ES256', { extractable: true })
    )
    keys.push({
      ...previous,
      kid: await calculateJwkThumbprint(previous),
      alg: 'ES256',
      use: 'sig'
    })
  }
  return { pem, privateKey, kid, keys }
}
