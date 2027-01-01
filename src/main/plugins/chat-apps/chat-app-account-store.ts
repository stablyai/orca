import { join } from 'node:path'
import { z } from 'zod'
import { lazyZodSchema } from '#shared/schema/lazy-zod-schema'
import { connectorStateFolder } from '../../bots/core/profile-state-root'
import { writeSealedConnectorCredentials } from '../../connector-cloud/local-connector-host-lifecycle'
import { CredentialRecordFile } from '../../credentials/credential-record-file'

const chatAppAccountSchema = lazyZodSchema(() =>
  z.object({
    /** Random, and the same until the owner disconnects: the plugin keeps its data under it. */
    account: z.uuid(),
    pluginKey: z.string().min(1),
    /** The id in the plugin's `contributes.chatApps`. */
    app: z.string().min(1),
    /** The Orca bot that answers there. */
    botId: z.string().min(1),
    login: z.record(z.string(), z.string()),
    /** Who the account is in the chat app, from its first connection on. */
    me: z.object({ id: z.string().min(1), name: z.string().optional() }).optional(),
    server: z.string().optional(),
    /** Whoever sent the pair code; until then the account answers nobody. */
    owner: z.object({ id: z.string().min(1), name: z.string().optional() }).optional(),
    /** What the app is called, also for when the plugin does not run. */
    appName: z.string().optional(),
    /** Orca stays out until the owner acts or a blocked plugin is replaced. */
    halted: z
      .object({
        state: z.enum(['signed-out', 'blocked', 'other-bot']),
        pluginVersion: z.string().min(1).optional(),
        text: z.string().optional()
      })
      .optional(),
    /** Not an account for the owner: its login is `unproven`, or it is `removed`. What is left of it
     *  is deleted. Such a record is `halted` too, so that an older Orca does not connect it. */
    leaving: z.enum(['unproven', 'removed']).optional()
  })
)

export type ChatAppAccount = z.infer<typeof chatAppAccountSchema>
export type ChatAppHalt = NonNullable<ChatAppAccount['halted']>

export function chatAppAccountsPath(userDataPath?: string): string {
  return join(connectorStateFolder('chat-apps', userDataPath), 'accounts.enc')
}

/** Sealed logins that nobody can open any more make room for a new one. */
export const dropUnreadableChatAppAccounts = (path: string): Promise<void> =>
  writeSealedConnectorCredentials('chat app', path, JSON.stringify({ version: 1, accounts: {} }))

type Rows = Readonly<Record<string, ChatAppAccount>>

/** The accounts with their logins, encrypted as our own connectors keep theirs. */
export class ChatAppAccountStore {
  private readonly file: CredentialRecordFile<ChatAppAccount>
  /** What the file says, as of the last change. */
  rows: Rows = {}

  constructor(path: string) {
    this.file = new CredentialRecordFile(path, 'chat app', 'accounts', chatAppAccountSchema)
  }

  /** The only way to write. Each change sees the one before it; the same rows write nothing. */
  change(edit: (rows: Rows) => Rows): Promise<void> {
    return this.file.serialized(async () => {
      const rows = await this.file.read()
      const next = edit(rows)
      if (next !== rows) {
        await this.file.write(next)
      }
      this.rows = next
    })
  }

  /** Leaves an account alone that is gone or leaving. */
  update(account: string, patch: Partial<ChatAppAccount>): Promise<void> {
    return this.change((rows) => {
      const row = rows[account]
      return row && !row.leaving ? { ...rows, [account]: { ...row, ...patch } } : rows
    })
  }
}
