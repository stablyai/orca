import { PhoneSshControl, PhoneSshRun } from '#shared/rpc-contract/ssh/phone-ssh'
import { PhoneSshLogins } from '../../../../ssh/phone/phone-ssh-login'
import { defineMethod, type RpcContext } from '../../core'

const logins = new WeakMap<RpcContext['runtime'], PhoneSshLogins>()

function forHost({ runtime }: RpcContext): PhoneSshLogins {
  let service = logins.get(runtime)
  if (!service) {
    service = new PhoneSshLogins()
    logins.set(runtime, service)
  }
  return service
}

export const PHONE_SSH_METHODS = [
  defineMethod({
    name: 'phoneSsh.run',
    permission: 'pairing-admin',
    share: 'not-shared',
    callers: { phone: 'refused', teammate: 'refused' },
    params: PhoneSshRun,
    handler: async (params, ctx) => {
      if (
        process.platform !== 'linux' ||
        ctx.runtime.parts.host.servesWithoutWindow() ||
        ctx.caller?.kind !== 'local-cli' ||
        ctx.plugin ||
        !ctx.signal ||
        !ctx.pairingAdmin
          ?.listDevices()
          .devices.some((device) => device.deviceId === params.phoneId && device.scope === 'mobile')
      ) {
        throw new Error('Select a paired iPhone from the local Linux CLI.')
      }
      return await forHost(ctx).run(params, ctx.signal)
    }
  }),
  defineMethod({
    name: 'phoneSsh.control',
    permission: 'device-self',
    share: 'not-shared',
    callers: { phone: 'paired-desktop', teammate: 'refused' },
    params: PhoneSshControl,
    handler: async (op, ctx) => {
      const current = ctx.deviceSelf?.isCurrentPhoneKey
      const { connectionId, pairedDeviceId } = ctx
      if (
        process.platform !== 'linux' ||
        ctx.runtime.parts.host.servesWithoutWindow() ||
        !current ||
        !connectionId ||
        !pairedDeviceId ||
        !ctx.pairedDeviceHeldByOneClient ||
        ctx.callerScope?.kind !== 'mobile' ||
        ctx.callerScope.delegated ||
        ctx.caller?.kind !== 'paired-device' ||
        ctx.caller.agent ||
        ctx.signal?.aborted
      ) {
        throw new Error('A direct iPhone pairing with a device key is required.')
      }
      return await forHost(ctx).control(
        {
          id: pairedDeviceId,
          connection: connectionId,
          current,
          onDisconnect: (cancel) =>
            ctx.runtime.parts.events.subscriptions.registerOwned(
              `phoneSsh:${connectionId}`,
              cancel,
              connectionId
            ).releaseIfCurrent
        },
        op
      )
    }
  })
] as const
