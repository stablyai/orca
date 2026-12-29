import { sameLarkInstallation } from './lark-app-binding'
import type { LarkAppCredential, LarkCredentialStore } from './lark-credential-store'

type CleanupDeps = {
  credentials: LarkCredentialStore
  getApp: (id: string) => LarkAppCredential | undefined
  listApps: () => LarkAppCredential[]
  serialize: (id: string, work: () => Promise<void>) => Promise<void>
  teardown: (id: string) => void
  discard: (id: string, installationId: string | undefined, allowUnbound: boolean) => Promise<void>
  removeState: (id: string) => Promise<void>
  changed?: () => void
}

export class LarkAppCleanup {
  constructor(private readonly deps: CleanupDeps) {}

  async disconnect(
    appId: string,
    options: { deleteCredentials?: boolean; binding?: LarkAppCredential } = {}
  ): Promise<void> {
    const binding =
      options.binding ?? this.deps.getApp(appId) ?? (await this.deps.credentials.getApp(appId))
    if (!binding) {
      return
    }
    const teardown = () => {
      const current = this.deps.getApp(appId)
      if (current && sameLarkInstallation(current, binding)) {
        this.deps.teardown(appId)
      }
    }
    teardown()
    await this.deps.serialize(appId, async () => {
      const cleanup = async () => {
        teardown()
        await this.deps.discard(appId, binding.installationId, options.deleteCredentials === true)
        if (options.deleteCredentials) {
          await this.deps.removeState(appId)
        }
      }
      await (options.deleteCredentials
        ? this.deps.credentials.deleteApp(
            appId,
            (entry) => sameLarkInstallation(entry, binding),
            cleanup
          )
        : cleanup())
    })
    this.deps.changed?.()
  }

  async forgetBot(botId: string): Promise<string[]> {
    const bindings = new Map(
      this.deps
        .listApps()
        .filter((app) => app.botId === botId)
        .map((app) => [app.appId, app])
    )
    for (const app of bindings.values()) {
      this.deps.teardown(app.appId)
    }
    for (const app of await this.deps.credentials.getAppsForBot(botId)) {
      if (!bindings.has(app.appId)) {
        bindings.set(app.appId, app)
      }
    }
    await Promise.all(
      [...bindings.values()].map((binding) =>
        this.disconnect(binding.appId, { deleteCredentials: true, binding })
      )
    )
    return [...bindings.keys()]
  }
}
