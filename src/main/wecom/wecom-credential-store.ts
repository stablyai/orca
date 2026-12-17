// Per-BotID encrypted credential store for WeCom AI bots that answer over the long connection.
import type { WeComJob } from './wecom-reminders'
import { randomUUID } from 'node:crypto'
import { join } from 'node:path'
import type {
  WeComConnectionState,
  WeComFailureReason
} from '../../shared/connector-bot-wecom-contract'
import { connectorStateFolder } from '../bots/profile-state-root'
import { inCredentialFileOrder } from '../credentials/credential-file-io'
import {
  WeComBotCredentialSchema,
  readRegistrations,
  writeRegistrations
} from './wecom-registration-file'
export type WeComBotCredential = {
  /** The BotID in WeCom's admin console; the connection's identity and its reply account. */
  wecomBotId: string
  /** The long-connection Secret. Never logged, never returned to a client. */
  secret: string
  /** The Orca bot this connection answers for. */
  botId: string
  ownerWecomUserId?: string
  ownerName?: string
  botName?: string
  receipts?: { id: string; at: number; result: string }[]
  pendingRemoval?: true
  jobs?: WeComJob[]
  installationId?: string
  updatedAt: string
}

export type WeComBotCredentialInput = Omit<WeComBotCredential, 'updatedAt' | 'installationId'> & {
  installationId?: string
  updatedAt?: string
}

export type WeComBotCredentialPatch = Partial<
  Omit<WeComBotCredential, 'wecomBotId' | 'installationId'>
>

/** What a client may see: everything but the Secret. */
export type WeComBotPublic = Omit<
  WeComBotCredential,
  'pendingRemoval' | 'receipts' | 'jobs' | 'secret' | 'installationId' | 'updatedAt'
>

export type WeComBotRuntimeFace = {
  connectionState: WeComConnectionState
  failureReason?: WeComFailureReason
}

export function defaultWeComCredentialStorePath(userDataPath?: string): string {
  return join(connectorStateFolder('wecom', userDataPath), 'bots.enc')
}

export class WeComCredentialStore {
  private readonly filePath: string

  constructor(filePath: string = defaultWeComCredentialStorePath()) {
    this.filePath = filePath
  }

  get path(): string {
    return this.filePath
  }

  listBots(): Promise<WeComBotCredential[]> {
    return this.serialized(async () => Object.values((await readRegistrations(this.filePath)).bots))
  }

  getBot(wecomBotId: string): Promise<WeComBotCredential | null> {
    return this.serialized(
      async () => (await readRegistrations(this.filePath)).bots[wecomBotId] ?? null
    )
  }

  getBotsForBot(botId: string): Promise<WeComBotCredential[]> {
    return this.serialized(async () =>
      Object.values((await readRegistrations(this.filePath)).bots).filter(
        (entry) => entry.botId === botId
      )
    )
  }

  // Before publishing a first card, record how to undo it. Publishing its credential
  // clears this intent atomically, so startup never treats a partial setup as a claim.
  stageSetup(botId: string, wecomBotId: string): Promise<void> {
    return this.serialized(async () => {
      const state = await readRegistrations(this.filePath)
      if (state.bots[wecomBotId] || state.unlinks[wecomBotId]) {
        throw new Error('wecom_binding_changed')
      }
      state.unlinks[wecomBotId] = botId
      await writeRegistrations(this.filePath, state)
    })
  }

  saveBot(
    input: WeComBotCredentialInput,
    options?: { finishSetup: boolean }
  ): Promise<WeComBotCredential> {
    return this.serialized(async () => {
      const state = await readRegistrations(this.filePath)
      const map = state.bots
      const saved: WeComBotCredential = WeComBotCredentialSchema.parse({
        ...input,
        installationId: input.installationId ?? randomId(),
        updatedAt: input.updatedAt ?? new Date().toISOString()
      })
      if (options?.finishSetup) {
        if (state.unlinks[saved.wecomBotId] !== saved.botId || map[saved.wecomBotId]) {
          throw new Error('wecom_binding_changed')
        }
        delete state.unlinks[saved.wecomBotId]
      } else if (state.unlinks[saved.wecomBotId]) {
        throw new Error('wecom_unlink_pending')
      }
      const prior = map[saved.wecomBotId]
      if (prior && prior.botId !== saved.botId) {
        throw new Error('wecom_bot_already_linked')
      }
      if (prior) {
        if (input.installationId && input.installationId !== prior.installationId) {
          throw new Error('wecom_binding_changed')
        }
        saved.installationId = prior.installationId ?? saved.installationId
        saved.ownerWecomUserId = prior.ownerWecomUserId
        saved.ownerName = prior.ownerName
        saved.pendingRemoval = prior.pendingRemoval
        saved.jobs = prior.jobs
        saved.receipts = prior.receipts
      } else if (input.installationId) {
        throw new Error('wecom_binding_changed')
      }
      map[saved.wecomBotId] = saved
      await writeRegistrations(this.filePath, state)
      return saved
    })
  }

  updateBot(
    wecomBotId: string,
    patch: WeComBotCredentialPatch,
    expected?: (existing: WeComBotCredential) => boolean
  ): Promise<WeComBotCredential | null> {
    return this.serialized(async () => {
      const state = await readRegistrations(this.filePath)
      const map = state.bots
      const existing = map[wecomBotId]
      if (!existing || (expected && !expected(existing))) {
        return null
      }
      const next: WeComBotCredential = WeComBotCredentialSchema.parse({
        ...existing,
        ...patch,
        wecomBotId,
        installationId: existing.installationId,
        updatedAt: patch.updatedAt ?? new Date().toISOString()
      })
      map[wecomBotId] = next
      await writeRegistrations(this.filePath, state)
      return next
    })
  }

  changeJobs<T>(
    credential: WeComBotCredential,
    edit: (jobs: WeComJob[], receipts: NonNullable<WeComBotCredential['receipts']>) => T
  ): Promise<T> {
    return this.serialized(async () => {
      const state = await readRegistrations(this.filePath)
      const map = state.bots
      const current = map[credential.wecomBotId]
      if (
        !current ||
        !credential.installationId ||
        current.installationId !== credential.installationId ||
        current.botId !== credential.botId ||
        !current.ownerWecomUserId ||
        current.ownerWecomUserId !== credential.ownerWecomUserId
      ) {
        throw new Error('wecom_binding_changed')
      }
      const jobs = current.jobs ?? []
      const result = edit(jobs, (current.receipts ??= []))
      current.jobs = jobs
      await writeRegistrations(this.filePath, state)
      return result
    })
  }

  deleteBot(wecomBotId: string, installationId?: string): Promise<boolean> {
    return this.serialized(async () => {
      const state = await readRegistrations(this.filePath)
      const map = state.bots
      if (
        !(wecomBotId in map) ||
        (installationId && map[wecomBotId]?.installationId !== installationId)
      ) {
        return false
      }
      delete map[wecomBotId]
      await writeRegistrations(this.filePath, state)
      return true
    })
  }

  pendingUnlinks(): Promise<Record<string, string>> {
    return this.serialized(async () => (await readRegistrations(this.filePath)).unlinks)
  }

  // Replace the credential and reminders with a cleanup record in the same encrypted write.
  beginUnlink(botId: string, wecomBotId: string): Promise<boolean> {
    return this.serialized(async () => {
      const state = await readRegistrations(this.filePath)
      const owner = state.bots[wecomBotId]?.botId ?? state.unlinks[wecomBotId]
      if (owner && owner !== botId) {
        return false
      }
      delete state.bots[wecomBotId]
      state.unlinks[wecomBotId] = botId
      await writeRegistrations(this.filePath, state)
      return true
    })
  }
  finishUnlink(botId: string, wecomBotId: string): Promise<void> {
    return this.serialized(async () => {
      const state = await readRegistrations(this.filePath)
      if (state.unlinks[wecomBotId] !== botId) {
        return
      }
      delete state.unlinks[wecomBotId]
      await writeRegistrations(this.filePath, state)
    })
  }

  stageRemoval(botId: string): Promise<void> {
    return this.serialized(async () => {
      const state = await readRegistrations(this.filePath)
      const map = state.bots
      const owned = Object.values(map).filter((entry) => entry.botId === botId)
      if (!owned.length) {
        return
      }
      for (const entry of owned) {
        entry.pendingRemoval = true
      }
      await writeRegistrations(this.filePath, state)
    })
  }

  deleteBotsForBot(botId: string): Promise<string[]> {
    return this.serialized(async () => {
      const state = await readRegistrations(this.filePath)
      const map = state.bots
      const removed: string[] = []
      for (const [wecomBotId, entry] of Object.entries(map)) {
        if (entry.botId === botId) {
          removed.push(wecomBotId)
          delete map[wecomBotId]
        }
      }
      if (removed.length > 0) {
        await writeRegistrations(this.filePath, state)
      }
      return removed
    })
  }

  private serialized<T>(operation: () => Promise<T>): Promise<T> {
    return inCredentialFileOrder(`${this.filePath}.mutation`, operation)
  }
}

function randomId(): string {
  return randomUUID()
}
