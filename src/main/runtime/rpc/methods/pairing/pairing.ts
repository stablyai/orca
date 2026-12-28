import { SHARE_SELF } from '../../../../../shared/bots/sharing/bot-share-rpc-methods'
import { defineMethod } from '../../core'
import {
  RENEW_PHONE_PASS_METHOD,
  RenewPhonePassParamsSchema
} from '../../../../../shared/phone-pass-contract'
import {
  DECLARE_ORCA_ACCOUNT_METHOD,
  DeclareOrcaAccountParamsSchema
} from '../../../../../shared/remote-runtime/pairing/paired-desktop-account-contract'
import {
  pairedCreatorInstanceOfTerminal,
  pairedCreatorOfTerminal
} from '../../server/pairing/paired-terminal-creators'
import {
  DELEGATED_MOBILE_DEVICE_SYNC_METHOD,
  DelegatedMobileDeviceSyncParamsSchema
} from '../../../../../shared/remote-runtime/pairing/delegated-mobile-device-contract'
import {
  DELEGATED_PHONE_SERVER_OFFER_METHOD,
  DelegatedPhoneServerOfferParamsSchema
} from '../../../../../shared/remote-runtime/pairing/delegated-phone-server-offer-contract'
import {
  PAIRED_DESKTOP_CREATE_MOBILE_OFFER_METHOD,
  PAIRED_DESKTOP_LIST_MOBILE_METHOD,
  PAIRED_DESKTOP_REVOKE_MOBILE_METHOD,
  PairedDesktopCreateMobileOfferParamsSchema,
  PairedDesktopRevokeMobileParamsSchema
} from '../../../../../shared/remote-runtime/pairing/paired-desktop-mobile-offer-contract'
import {
  ORCAD_DECLARE_CLIENT_METHOD,
  ORCAD_PEER_DESKTOPS_METHOD,
  OrcadDeclareClientParamsSchema,
  OrcadPeerDesktopsParamsSchema
} from '../../../../../shared/remote-runtime/orcad-lifecycle/orcad-peer-desktops-contract'
import { RegisterDeviceKeyParamsSchema } from '../../../../../shared/remote-runtime/pairing/device-key-registration-contract'
import { REGISTER_DEVICE_KEY_METHOD } from '../../../../../shared/remote-runtime/pairing/device-key-capability'
import { EXCHANGE_PAIRING_TICKET_METHOD } from '../../../../../shared/remote-runtime/pairing/ticket-exchange-capability'
import { ExchangePairingTicketParamsSchema } from '../../../../../shared/remote-runtime/pairing/ticket-exchange-contract'
import {
  PairingGetEndpointsParamsSchema,
  PairingProvisionRelayParamsSchema
} from '../../../../../shared/remote-runtime/relay/mobile-relay-credential-contract'
import {
  PAIRING_GET_DIRECT_ENDPOINTS_METHOD,
  PairingGetDirectEndpointsParamsSchema
} from '../../../../../shared/remote-runtime/pairing/pairing-direct-endpoints-contract'
import {
  PAIRING_CREATE_OFFER_METHOD,
  PairingCreateOfferParamsSchema
} from '../../../../../shared/remote-runtime/pairing/pairing-create-offer-contract'
import {
  PAIRING_LIST_DEVICES_METHOD,
  PAIRING_REVOKE_DEVICE_METHOD,
  PairingRevokeDeviceParamsSchema
} from '../../../../../shared/remote-runtime/pairing/pairing-device-admin-contract'

import {
  DECLARE_MOBILE_DEVICE_METHOD,
  MobileDeviceIdentitySchema
} from '../../../../../shared/remote-runtime/pairing/mobile-device-identity-contract'

export const PAIRING_METHODS = [
  defineMethod({
    name: PAIRING_CREATE_OFFER_METHOD,
    // Only this host's owner CLI gets the context; paired clients and phones never hold pairing-admin.
    permission: 'pairing-admin',
    share: 'not-shared',
    callers: { phone: 'refused', teammate: 'refused' },
    params: PairingCreateOfferParamsSchema,
    handler: async (params, ctx) => {
      if (!ctx.pairingAdmin) {
        throw new Error('pairing_context_unavailable')
      }
      const { callerTerminalHandle, ...offer } = params
      return await ctx.pairingAdmin.create(
        offer,
        pairedCreatorOfTerminal(callerTerminalHandle),
        pairedCreatorInstanceOfTerminal(callerTerminalHandle)
      )
    }
  }),
  defineMethod({
    name: PAIRING_LIST_DEVICES_METHOD,
    permission: 'pairing-admin',
    share: 'not-shared',
    callers: { phone: 'refused', teammate: 'refused' },
    params: null,
    handler: (_params, ctx) => {
      if (!ctx.pairingAdmin) {
        throw new Error('pairing_context_unavailable')
      }
      return ctx.pairingAdmin.listDevices()
    }
  }),
  defineMethod({
    name: PAIRING_REVOKE_DEVICE_METHOD,
    permission: 'pairing-admin',
    share: 'not-shared',
    callers: { phone: 'refused', teammate: 'refused' },
    params: PairingRevokeDeviceParamsSchema,
    handler: ({ deviceId }, ctx) => {
      if (!ctx.pairingAdmin) {
        throw new Error('pairing_context_unavailable')
      }
      return ctx.pairingAdmin.revokeDevice(deviceId)
    }
  }),
  defineMethod({
    name: 'pairing.getEndpoints',
    permission: 'pairing-admin',
    share: SHARE_SELF,
    callers: { phone: 'paired-desktop', teammate: { class: 'own', hostWindow: 'none' } },
    params: PairingGetEndpointsParamsSchema,
    handler: async (params, ctx) => {
      if (!ctx.pairing) {
        throw new Error('pairing_context_unavailable')
      }
      return await ctx.pairing.getEndpoints(params)
    }
  }),
  defineMethod({
    name: PAIRING_GET_DIRECT_ENDPOINTS_METHOD,
    permission: 'pairing-admin',
    share: 'not-shared',
    callers: { phone: 'paired-desktop', teammate: 'refused' },
    params: PairingGetDirectEndpointsParamsSchema,
    handler: async (_params, ctx) => {
      if (!ctx.pairingDirectEndpoints) {
        throw new Error('pairing_context_unavailable')
      }
      return { v: 1, endpoints: await ctx.pairingDirectEndpoints() }
    }
  }),
  defineMethod({
    name: 'pairing.provisionRelay',
    permission: 'pairing-admin',
    share: SHARE_SELF,
    callers: { phone: 'paired-desktop', teammate: { class: 'own', hostWindow: 'none' } },
    params: PairingProvisionRelayParamsSchema,
    handler: async (params, ctx) => {
      if (!ctx.pairing) {
        throw new Error('pairing_context_unavailable')
      }
      return await ctx.pairing.provisionRelay(params)
    }
  }),
  defineMethod({
    name: REGISTER_DEVICE_KEY_METHOD,
    permission: 'device-self',
    share: 'not-shared',
    callers: { phone: 'paired-desktop', teammate: { class: 'own', hostWindow: 'none' } },
    params: RegisterDeviceKeyParamsSchema,
    handler: (params, ctx) => {
      if (!ctx.deviceSelf) {
        throw new Error('device_key_registration_unavailable')
      }
      return ctx.deviceSelf.registerDeviceKey(params)
    }
  }),
  defineMethod({
    name: DECLARE_ORCA_ACCOUNT_METHOD,
    permission: 'device-self',
    share: 'not-shared',
    callers: { phone: 'refused', teammate: { class: 'own', hostWindow: 'none' } },
    params: DeclareOrcaAccountParamsSchema,
    handler: (params, ctx) => {
      ctx.deviceSelf?.declareOrcaAccount(params.account, params.clientInstanceId)
      return {}
    }
  }),
  defineMethod({
    name: DECLARE_MOBILE_DEVICE_METHOD,
    permission: 'device-self',
    share: 'not-shared',
    callers: { phone: 'paired-desktop', teammate: { class: 'own', hostWindow: 'none' } },
    params: MobileDeviceIdentitySchema,
    handler: (params, ctx) => {
      ctx.deviceSelf?.declareMobileIdentity(params)
      return {}
    }
  }),
  defineMethod({
    name: EXCHANGE_PAIRING_TICKET_METHOD,
    permission: 'device-self',
    share: 'not-shared',
    callers: { phone: 'paired-desktop', teammate: { class: 'own', hostWindow: 'none' } },
    params: ExchangePairingTicketParamsSchema,
    handler: (params, ctx) => {
      if (!ctx.deviceSelf) {
        throw new Error('pairing_ticket_exchange_unavailable')
      }
      return ctx.deviceSelf.exchangePairingTicket(params)
    }
  }),
  defineMethod({
    name: RENEW_PHONE_PASS_METHOD,
    permission: 'device-self',
    share: SHARE_SELF,
    callers: { phone: 'paired-desktop', teammate: { class: 'own', hostWindow: 'none' } },
    params: RenewPhonePassParamsSchema,
    handler: async ({ phonePass }, ctx) => {
      if (!ctx.renewPhonePass) {
        throw new Error('phone_pass_unavailable')
      }
      return await ctx.renewPhonePass(phonePass)
    }
  }),
  defineMethod({
    name: ORCAD_PEER_DESKTOPS_METHOD,
    // Paired desktops lack pairing-admin; they learn only other desktops' names, never credentials.
    permission: 'workspace',
    share: 'not-shared',
    callers: { phone: 'refused', teammate: 'refused' },
    params: OrcadPeerDesktopsParamsSchema,
    handler: (params, ctx) => {
      if (!ctx.peerDesktops) {
        throw new Error('runtime_device_required')
      }
      return ctx.peerDesktops.list(params.clientInstanceId)
    }
  }),
  defineMethod({
    name: ORCAD_DECLARE_CLIENT_METHOD,
    permission: 'workspace',
    share: 'not-shared',
    callers: { phone: 'refused', teammate: 'refused' },
    params: OrcadDeclareClientParamsSchema,
    handler: (params, ctx) => {
      if (!ctx.peerDesktops) {
        throw new Error('runtime_device_required')
      }
      ctx.peerDesktops.declare(params.clientInstanceId)
      return {}
    }
  }),
  defineMethod({
    name: DELEGATED_MOBILE_DEVICE_SYNC_METHOD,
    // Paired desktops lack pairing-admin but must manage their children within rpc-caller-scope.
    permission: 'workspace',
    share: 'not-shared',
    callers: { phone: 'refused', teammate: 'refused' },
    params: DelegatedMobileDeviceSyncParamsSchema,
    handler: (params, ctx) => {
      if (!ctx.delegatedMobileDevices) {
        throw new Error('runtime_device_required')
      }
      return ctx.delegatedMobileDevices.sync(params.phones, params.clientInstanceId)
    }
  }),
  defineMethod({
    name: DELEGATED_PHONE_SERVER_OFFER_METHOD,
    // A relayed phone can already run terminals here; this grants nothing new, and never pairing-admin.
    permission: 'workspace',
    share: 'not-shared',
    // A relayed phone asks the server itself for its own pairing; the server refuses any other caller.
    callers: { phone: 'execution-host', teammate: 'refused' },
    params: DelegatedPhoneServerOfferParamsSchema,
    handler: async (params, ctx) => {
      if (!ctx.delegatedPhoneServerOffers) {
        throw new Error('delegated_phone_required')
      }
      return await ctx.delegatedPhoneServerOffers.create(params)
    }
  }),
  defineMethod({
    name: PAIRED_DESKTOP_CREATE_MOBILE_OFFER_METHOD,
    // A paired desktop can already run terminals here; this grants no runtime links or pairing-admin.
    permission: 'workspace',
    share: 'not-shared',
    callers: { phone: 'refused', teammate: 'refused' },
    params: PairedDesktopCreateMobileOfferParamsSchema,
    handler: async (params, ctx) => {
      if (!ctx.pairedDesktopMobileOffers) {
        throw new Error('runtime_device_required')
      }
      return await ctx.pairedDesktopMobileOffers.create(params)
    }
  }),
  defineMethod({
    name: PAIRED_DESKTOP_LIST_MOBILE_METHOD,
    permission: 'workspace',
    share: 'not-shared',
    callers: { phone: 'refused', teammate: 'refused' },
    params: null,
    handler: (_params, ctx) => {
      if (!ctx.pairedDesktopMobileOffers) {
        throw new Error('runtime_device_required')
      }
      return ctx.pairedDesktopMobileOffers.listMobile()
    }
  }),
  defineMethod({
    name: PAIRED_DESKTOP_REVOKE_MOBILE_METHOD,
    permission: 'workspace',
    share: 'not-shared',
    callers: { phone: 'refused', teammate: 'refused' },
    params: PairedDesktopRevokeMobileParamsSchema,
    handler: ({ deviceId }, ctx) => {
      if (!ctx.pairedDesktopMobileOffers) {
        throw new Error('runtime_device_required')
      }
      return ctx.pairedDesktopMobileOffers.revokeMobile(deviceId)
    }
  })
]
