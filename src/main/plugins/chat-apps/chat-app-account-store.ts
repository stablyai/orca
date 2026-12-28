import { join } from 'node:path'
import { z } from 'zod'
import { lazyZodSchema } from '#shared/schema/lazy-zod-schema'
import { connectorStateFolder } from '../../bots/core/profile-state-root'
import { CredentialRecordFile } from '../../credentials/credential-record-file'

const personSchema = z.object({ id: z.string().min(1), name: z.string().optional() })

const chatAppAccountSchema = lazyZodSchema(() =>
  z.object({
    /** Random, and the same until the owner disconnects: the plugin keeps its data under it. */
    account: z.string().min(1),
    pluginKey: z.string().min(1),
    /** The id in the plugin's `contributes.chatApps`. */
    app: z.string().min(1),
    /** The Orca bot that answers there. */
    botId: z.string().min(1),
    login: z.record(z.string(), z.string()),
    /** Who the account is in the chat app, from its first connection on. */
    me: personSchema.optional(),
    server: z.string().optional(),
    /** Orca stays out until the owner acts, also after a restart. */
    halted: z
      .object({
        state: z.enum(['signed-out', 'blocked', 'other-bot']),
        text: z.string().optional()
      })
      .optional()
  })
)

export type ChatAppAccount = z.infer<typeof chatAppAccountSchema>
export type ChatAppHalt = NonNullable<ChatAppAccount['halted']>

export function chatAppAccountsPath(userDataPath?: string): string {
  return join(connectorStateFolder('chat-apps', userDataPath), 'accounts.enc')
}

/** The connected accounts with their logins, encrypted as our own connectors keep theirs. */
export class ChatAppAccountStore {
  private readonly file: CredentialRecordFile<ChatAppAccount>

  constructor(path: string) {
    this.file = new CredentialRecordFile(path, 'chat app', 'accounts', chatAppAccountSchema)
  }

  list(): Promise<ChatAppAccount[]> {
    return this.file.serialized(async () => Object.values(await this.file.read()))
  }

  save(record: ChatAppAccount): Promise<void> {
    return this.file.serialized(async () =>
      this.file.write({ ...(await this.file.read()), [record.account]: record })
    )
  }

  delete(account: string): Promise<void> {
    return this.file.serialized(async () => {
      const { [account]: removed, ...rest } = await this.file.read()
      if (removed) {
        await this.file.write(rest)
      }
    })
  }
}
