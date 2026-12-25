import { join } from 'node:path'
import { connectorStateFolder } from '../bots/profile-state-root'
import {
  installLocalConnectorHost,
  type InstalledLocalConnectorHost
} from '../connector-cloud/local-connector-host-lifecycle'
import type { DingTalkHostDeps, DingTalkHostService } from './dingtalk-host-service'
import type { DingTalkSetup } from './dingtalk-setup'
import type { OrcaRuntimeService } from '../runtime/orca-runtime'
import { dingTalkConnectorOn, onDingTalkConnectorSwitched } from './dingtalk-switch'

type RuntimeConnector = {
  service: DingTalkHostService | null
  setup: () => Promise<DingTalkSetup>
  lifecycle: InstalledLocalConnectorHost<DingTalkHostService>
}

const installed = new WeakMap<object, RuntimeConnector>()
export const dingTalkHostFor = (runtime: object): RuntimeConnector | undefined =>
  installed.get(runtime)

export function installDingTalkHost(
  runtime: object,
  path: string,
  deps: Omit<DingTalkHostDeps, 'credentialPath'>,
  isEnabled: () => boolean
): () => void {
  const credentialFilePath = () => join(connectorStateFolder('dingtalk', path), 'apps.enc')
  let setup: Promise<DingTalkSetup> | undefined
  const stopSetup = () => {
    void setup?.then((value) => value.stop())
    setup = undefined
  }
  const lifecycle = installLocalConnectorHost({
    tag: 'dingtalk',
    isEnabled,
    hasConfiguredRecords: () => deps.getBots().some((bot) => Boolean(bot.dingtalkApp)),
    credentialFilePath,
    createService: async () => {
      const { DingTalkHostService: Service } = await import('./dingtalk-host-service')
      return new Service({ ...deps, credentialPath: credentialFilePath() })
    },
    onInstance: (service) => {
      const state = installed.get(runtime)
      if (state?.lifecycle === lifecycle) {
        state.service = service
      }
    },
    onStateChanged: deps.changed,
    watchEnabled: (changed) =>
      onDingTalkConnectorSwitched((on) => {
        if (!on) {
          stopSetup()
        }
        changed(on)
      })
  })
  installed.set(runtime, {
    lifecycle,
    service: null,
    setup: () =>
      (setup ??= import('./dingtalk-setup').then(
        ({ DingTalkSetup }) => new DingTalkSetup({ ...deps, credentialPath: credentialFilePath() })
      ))
  })
  return () => {
    if (installed.get(runtime)?.lifecycle === lifecycle) {
      installed.delete(runtime)
    }
    stopSetup()
    lifecycle.stop()
  }
}

/** DingTalk on the runtime's bots, conversations and Settings; off while the app is fenced. */
export function installRuntimeDingTalkHost(
  runtime: OrcaRuntimeService,
  path: string,
  deps: Pick<DingTalkHostDeps, 'getBots' | 'host'>,
  isFenced: () => boolean
): () => void {
  const stop = installDingTalkHost(
    runtime,
    path,
    {
      ...deps,
      updateBot: (id, edit) => runtime.bots.update(id, edit),
      seam: () => runtime.getExternalConversationSeam(),
      changed: () => runtime.notifyBotsChanged({ kinds: ['settings'] })
    },
    () => !isFenced() && dingTalkConnectorOn()
  )
  const unwatch = runtime.onBotsWritten(() => dingTalkHostFor(runtime)?.service?.reconcileBots())
  return () => {
    unwatch()
    stop()
  }
}
