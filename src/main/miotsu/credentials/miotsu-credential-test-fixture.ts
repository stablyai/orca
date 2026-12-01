import { randomBytes } from 'node:crypto'
import { readFileSync } from 'node:fs'
import { mkdtemp, readFile, readdir } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import path, { join } from 'node:path'
import type { SecretSealing, SecretStore } from '../../../shared/secure-storage/secret-store'
import { MiotsuCredentialStore } from './miotsu-credential-store'
import type { MiotsuDiscoveryTransport } from '../discovery/miotsu-discovery-fetch'
import type { MiotsuApiTransport } from './miotsu-api-client'

export const TEST_MANIFEST_ORIGIN = 'https://miotsu.example.test'
export const TEST_INSTALLATION = '3f2504e0-4f89-41d3-9a0c-0305e82c3301'

export function testToken(): string {
  return `sct_${randomBytes(16).toString('hex')}`
}

export function memorySecretStore(sealing: SecretSealing = { kind: 'os-keychain' }): SecretStore {
  return {
    isEncryptionAvailable: () => sealing.kind !== 'none',
    encryptString: (plainText) => {
      if (sealing.kind === 'none') {
        throw new Error('no keychain')
      }
      return Buffer.from(`sealed:${Buffer.from(plainText, 'utf8').toString('hex')}`, 'utf8')
    },
    decryptString: (cipher) => {
      const text = cipher.toString('utf8')
      if (!text.startsWith('sealed:')) {
        throw new Error('not sealed')
      }
      return Buffer.from(text.slice('sealed:'.length), 'hex').toString('utf8')
    },
    describeProtectionGap: () => (sealing.kind === 'none' ? sealing.reason : null),
    describeSealing: () => sealing
  }
}

export async function temporaryCredentialStore(
  secretStore: SecretStore = memorySecretStore()
): Promise<{ store: MiotsuCredentialStore; directory: string }> {
  const directory = await mkdtemp(join(tmpdir(), 'kairo-miotsu-'))
  return {
    directory,
    store: new MiotsuCredentialStore({ baseDirectory: directory, secretStore: () => secretStore })
  }
}

export type FakeRequest = {
  url: string
  method: string
  headers: Record<string, string>
}

export type FakeMiotsuServer = {
  transport: MiotsuDiscoveryTransport & MiotsuApiTransport
  requests: FakeRequest[]
}

export function fakeMiotsuServer(options: {
  manifest?: unknown
  verify?: (request: FakeRequest) => Response
  revoke?: (request: FakeRequest) => Response
}): FakeMiotsuServer {
  const requests: FakeRequest[] = []
  const manifestText = JSON.stringify(options.manifest ?? manifestFromFixture())
  const transport = {
    async resolve(): Promise<readonly string[]> {
      return ['93.184.216.34']
    },
    async request(url: string, init: RequestInit): Promise<Response> {
      const headers = Object.fromEntries(new Headers(init.headers).entries())
      const request = { url, method: init.method ?? 'GET', headers }
      requests.push(request)
      if (url.endsWith('/.well-known/saelix-connect')) {
        return jsonResponse(manifestText)
      }
      if (url.includes('/projects?limit=1')) {
        return options.verify?.(request) ?? jsonResponse(JSON.stringify({ items: [] }))
      }
      if (url.endsWith('/tokens/current') && request.method === 'DELETE') {
        return options.revoke?.(request) ?? new Response(null, { status: 204 })
      }
      return new Response(null, { status: 404 })
    }
  }
  return { transport, requests }
}

export function manifestFromFixture(): Record<string, unknown> {
  const manifest: Record<string, unknown> = JSON.parse(
    readFileSync(
      path.join(
        import.meta.dirname,
        '..',
        '..',
        '..',
        'shared',
        'saelix-connect',
        '__fixtures__',
        'valid',
        'discovery-manifest.json'
      ),
      'utf8'
    )
  )
  return manifest
}

function jsonResponse(body: string): Response {
  return new Response(body, {
    status: 200,
    headers: { 'content-type': 'application/json; charset=utf-8' }
  })
}

export async function readTree(root: string): Promise<{ path: string; text: string }[]> {
  const entries = await readdir(root, { withFileTypes: true, recursive: true })
  const files: { path: string; text: string }[] = []
  for (const entry of entries) {
    if (!entry.isFile()) {
      continue
    }
    const path = join(entry.parentPath, entry.name)
    files.push({ path, text: await readFile(path, 'utf8') })
  }
  return files
}
