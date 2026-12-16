import { readFile, rm } from 'node:fs/promises'
import { dirname, join } from 'node:path'
import type { DingTalkPerson } from '../../shared/connector-bot-dingtalk-contract'
import { writeSealedConnectorCredentials } from '../connector-cloud/local-connector-host-lifecycle'
import { inCredentialFileOrder } from '../credentials/credential-file-io'
import { readStoredCredentialToken } from '../credentials/integration-credential-file'
import type { DingTalkApp } from './dingtalk-credential-store'
import type { DingTalkDirectory } from './dingtalk-directory'
import { dingTalkRecord, dingTalkString } from './dingtalk-http'
import { dingTalkReceiptKey } from './dingtalk-message-ledger'

const MAX_SEEN = 200
type Seen = DingTalkPerson & { lastSeenAt: number }

function peoplePath(credentialPath: string, botId: string) {
  return join(dirname(credentialPath), `people-${dingTalkReceiptKey(botId)}.enc`)
}

export function forgetDingTalkPeople(credentialPath: string, botId: string) {
  const path = peoplePath(credentialPath, botId)
  return inCredentialFileOrder(`${path}.people`, () => rm(path, { force: true }))
}

export class DingTalkPeople {
  private seen: Seen[] = []
  private owner?: string
  private readonly path: string
  readonly ready: Promise<void>

  constructor(
    credentialPath: string,
    private readonly app: DingTalkApp,
    private readonly changed: () => void,
    private readonly signal: AbortSignal
  ) {
    this.path = peoplePath(credentialPath, app.botId)
    this.ready = inCredentialFileOrder(`${this.path}.people`, () => this.load()).catch(
      () => undefined
    )
  }

  get ownerName() {
    return this.owner ?? this.seen.find((p) => p.staffId === this.app.ownerStaffId)?.name
  }

  async remember(staffId: string, nickname: unknown): Promise<void> {
    const name = dingTalkString(nickname)?.trim()
    if (!name || name.length > 128 || !/^\S{1,128}$/.test(staffId)) {
      return
    }
    await this.ready
    if (this.signal.aborted) {
      return
    }
    const previous = this.ownerName
    this.owner = this.app.ownerStaffId === staffId ? name : previous
    this.seen = [
      { staffId, name, lastSeenAt: Date.now() },
      ...this.seen.filter((p) => p.staffId !== staffId)
    ].slice(0, MAX_SEEN)
    if (this.ownerName !== previous) {
      this.changed()
    }
    await this.save()
  }

  async list(query: string, directory: DingTalkDirectory): Promise<DingTalkPerson[]> {
    await this.ready
    const remote = query ? await directory.search(query) : []
    if (this.signal.aborted) {
      return []
    }
    const owner = remote.find((person) => person.staffId === this.app.ownerStaffId)
    if (owner && this.ownerName !== owner.name) {
      this.owner = owner.name
      this.changed()
      await this.save()
    }
    const needle = query.toLowerCase()
    const result = new Map<string, DingTalkPerson>()
    for (const { staffId, name } of [...remote, ...this.seen]) {
      if (
        staffId !== this.app.ownerStaffId &&
        !result.has(staffId) &&
        name.toLowerCase().includes(needle)
      ) {
        result.set(staffId, { staffId, name })
      }
    }
    return [...result.values()]
  }

  private async load() {
    const raw = await readFile(this.path)
    const text = await readStoredCredentialToken('DingTalk', raw)
    const data = dingTalkRecord(JSON.parse(text ?? ''))
    if (data?.installationId !== this.app.installationId || !Array.isArray(data.seen)) {
      return
    }
    for (const item of data.seen.slice(0, MAX_SEEN)) {
      const entry = dingTalkRecord(item)
      const staffId = dingTalkString(entry?.staffId)
      const name = dingTalkString(entry?.name)
      if (staffId && name && typeof entry?.lastSeenAt === 'number') {
        this.seen.push({ staffId, name, lastSeenAt: entry.lastSeenAt })
      }
    }
    if (this.app.ownerStaffId && data.ownerStaffId === this.app.ownerStaffId) {
      this.owner = dingTalkString(data.ownerName)
    }
  }

  private save() {
    const { installationId, ownerStaffId } = this.app
    const payload = JSON.stringify({
      installationId,
      ownerStaffId,
      ownerName: this.ownerName,
      seen: this.seen
    })
    return inCredentialFileOrder(`${this.path}.people`, () =>
      writeSealedConnectorCredentials('DingTalk', this.path, payload)
    ).catch(() => undefined)
  }
}
