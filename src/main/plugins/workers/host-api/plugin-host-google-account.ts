import { createHmac, randomBytes } from 'node:crypto'
import { mkdir, readFile, writeFile } from 'node:fs/promises'
import { dirname } from 'node:path'
import type { GoogleConnect } from '../../../google/google-connect'
import { resolveGoogleConnect } from '../../../google/google-connect-slot'
import { googleApi, type GoogleApi } from '../../../google/google-api-client'
import type { PluginCapability } from '#shared/plugins/capabilities/plugin-capabilities'
import { PluginHostCallError } from './plugin-host-call-scope'

export type PluginGoogleAccount = {
  id: string
  email: string
  services: string[]
  status: 'connected' | 'needs_reauth'
  isDefault: boolean
}

export class PluginGoogleAccounts {
  private readonly keyPath: string
  private key: Promise<string> | null = null

  constructor(
    input: {
      key?: string
      keyPath?: string
      listAccounts?: () => Promise<
        {
          email: string
          status: 'connected' | 'reconnect'
          services: { service: string; state: string }[]
        }[]
      >
      defaultAccount?: () => Promise<string | null>
      api?: (email: string) => Promise<GoogleApi>
    } = {}
  ) {
    const fixedKey = input.key
    this.keyPath = input.keyPath ?? ''
    if (fixedKey) {
      this.key = Promise.resolve(fixedKey)
    }
    this.load = input.listAccounts ?? (async () => (await requireConnect()).accounts())
    this.default = input.defaultAccount ?? (async () => (await requireConnect()).defaultAccount())
    this.client = input.api ?? ((email) => googleApi(email))
  }

  private readonly load: () => Promise<
    {
      email: string
      status: 'connected' | 'reconnect'
      services: { service: string; state: string }[]
    }[]
  >
  private readonly default: () => Promise<string | null>
  private readonly client: (email: string) => Promise<GoogleApi>

  async list(): Promise<PluginGoogleAccount[]> {
    const [accounts, defaultAccount] = await Promise.all([this.load(), this.default()])
    return Promise.all(
      accounts.slice(0, 50).map(async (account) => ({
        id: await this.ref(account.email),
        email: account.email,
        services: account.services
          .filter((service) => service.state === 'ready')
          .map((service) => service.service),
        status: account.status === 'connected' ? 'connected' : 'needs_reauth',
        isDefault: defaultAccount?.toLowerCase() === account.email.toLowerCase()
      }))
    )
  }

  async resolve(
    grant: PluginCapability,
    reference: string
  ): Promise<{ email: string; api: GoogleApi }> {
    if (!/^google:[A-Za-z0-9_-]{32,128}$/.test(reference)) {
      throw new PluginHostCallError(
        'not_permitted',
        'Google account reference is not available on this host'
      )
    }
    const account = (await this.list()).find((entry) => entry.id === reference)
    if (!account) {
      throw new PluginHostCallError('not_permitted', 'Google account is not connected on this host')
    }
    if (grant.scope?.accounts?.length) {
      const allowed = new Set(grant.scope.accounts.map((value) => value.toLowerCase()))
      if (!allowed.has(account.id.toLowerCase()) && !allowed.has(account.email.toLowerCase())) {
        throw new PluginHostCallError(
          'not_permitted',
          'Google account is outside the approved scope'
        )
      }
    }
    if (account.status !== 'connected') {
      throw new PluginHostCallError('unavailable', 'Google account must be reconnected in Orca')
    }
    return { email: account.email, api: await this.client(account.email) }
  }

  private async ref(email: string): Promise<string> {
    const key = await this.keyValue()
    return `google:${createHmac('sha256', key).update(email.toLowerCase()).digest('base64url')}`
  }

  private async keyValue(): Promise<string> {
    const existing = this.key
    if (existing) {
      return existing
    }
    const pending = readGoogleRefKey(this.keyPath)
    this.key = pending
    try {
      return await pending
    } catch (error) {
      if (this.key === pending) {
        this.key = null
      }
      throw error
    }
  }
}

async function readGoogleRefKey(path: string): Promise<string> {
  if (!path) {
    throw new PluginHostCallError('unavailable', 'Google account references are not configured')
  }
  try {
    const saved = (await readFile(path, 'utf8')).trim()
    if (/^[A-Za-z0-9_-]{32,128}$/.test(saved)) {
      return saved
    }
  } catch {
    // The first use creates this host-local key.
  }
  const key = randomBytes(32).toString('base64url')
  await mkdir(dirname(path), { recursive: true })
  try {
    await writeFile(path, key, { encoding: 'utf8', flag: 'wx', mode: 0o600 })
    return key
  } catch {
    try {
      const raced = (await readFile(path, 'utf8')).trim()
      if (/^[A-Za-z0-9_-]{32,128}$/.test(raced)) {
        return raced
      }
    } catch {
      // Report one stable refusal rather than the filesystem error.
    }
    throw new PluginHostCallError('unavailable', 'Google account references are not available')
  }
}

async function requireConnect(): Promise<GoogleConnect> {
  const connect = await resolveGoogleConnect()
  if (!connect) {
    throw new PluginHostCallError('unavailable', 'Google is not available on this Orca host')
  }
  return connect
}
