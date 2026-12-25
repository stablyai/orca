import type {
  DingTalkCredentials,
  DingTalkPerson
} from '../../shared/connector-bot-dingtalk-contract'
import {
  type DingTalkHttp,
  DingTalkRequestError,
  dingTalkRecord,
  dingTalkString
} from './dingtalk-http'

const DETAIL_LIMIT = 10
const CACHE_MS = 5 * 60_000

export class DingTalkDirectory {
  private retryAt = 0
  private readonly names = new Map<string, { name: string; expiry: number }>()
  private legacy?: { token: string; expiry: number }

  constructor(
    private readonly http: DingTalkHttp,
    private readonly credentials: DingTalkCredentials,
    private readonly accessToken: () => Promise<string>,
    private readonly lifetime?: AbortSignal
  ) {}

  async search(query: string): Promise<DingTalkPerson[]> {
    if (!query || this.lifetime?.aborted || Date.now() < this.retryAt) {
      return []
    }
    const limit = AbortSignal.timeout(5_000)
    const signal = this.lifetime ? AbortSignal.any([this.lifetime, limit]) : limit
    const found: DingTalkPerson[] = []
    try {
      const { list } = await this.http.request(
        '/v1.0/contact/users/search',
        { queryWord: query, offset: 0, size: 20 },
        { token: await this.accessToken(), signal }
      )
      if (!Array.isArray(list)) {
        return []
      }
      const ids = new Set(
        list.filter((id): id is string => typeof id === 'string' && /^\S{1,128}$/.test(id))
      )
      const missing: string[] = []
      for (const staffId of [...ids].slice(0, DETAIL_LIMIT)) {
        const cached = this.names.get(staffId)
        if (cached && cached.expiry > Date.now()) {
          found.push({ staffId, name: cached.name })
        } else {
          missing.push(staffId)
        }
      }
      if (missing.length) {
        const token = await this.detailToken(signal)
        // Probe permission on the first profile before requesting any more.
        for (let i = 0; i < missing.length;) {
          const batch = missing.slice(i, i + (i === 0 ? 1 : 3))
          i += batch.length
          const people = await Promise.all(batch.map((id) => this.profile(id, token, signal)))
          for (const person of people) {
            if (person) {
              found.push(person)
            }
          }
        }
      }
    } catch (error) {
      if (error instanceof DingTalkRequestError && error.kind === 'auth_error') {
        this.legacy = undefined
      }
      this.retryAt =
        Date.now() +
        (error instanceof DingTalkRequestError && error.kind === 'rejected' ? 60_000 : 5_000)
    }
    return found
  }

  private async detailToken(signal: AbortSignal): Promise<string> {
    if (this.legacy && this.legacy.expiry > Date.now()) {
      return this.legacy.token
    }
    const response = await this.http.request(
      '/gettoken',
      {},
      {
        method: 'GET',
        legacyParams: {
          appkey: this.credentials.clientId,
          appsecret: this.credentials.clientSecret
        },
        signal
      }
    )
    const token = dingTalkString(response.access_token)
    if (!token) {
      throw new DingTalkRequestError('rejected')
    }
    const ttl = typeof response.expires_in === 'number' ? response.expires_in : 120
    this.legacy = { token, expiry: Date.now() + Math.max(0, ttl - 60) * 1_000 }
    return token
  }

  private async profile(staffId: string, token: string, signal: AbortSignal) {
    const response = await this.http.request(
      '/topapi/v2/user/get',
      { userid: staffId },
      {
        legacyParams: { access_token: token },
        signal
      }
    )
    const user = dingTalkRecord(response.result)
    const name = dingTalkString(user?.name)?.trim()
    const returnedId = user?.userid ?? user?.userId
    if (!name || name.length > 128 || (returnedId != null && returnedId !== staffId)) {
      return undefined
    }
    this.names.set(staffId, { name, expiry: Date.now() + CACHE_MS })
    if (this.names.size > 200) {
      this.names.delete(this.names.keys().next().value!)
    }
    return { staffId, name }
  }
}
