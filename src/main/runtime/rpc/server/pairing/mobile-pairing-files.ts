import { E2EE_KEYPAIR_FILENAME } from '../../../../../shared/remote-runtime/host-store/runtime-e2ee-keypair-file'

export const DEVICE_REGISTRY_FILENAME = 'orca-devices.json'
// Not migrated with the files below: their legacy folder predates sharing, and that copy needs all of them.
export const BOT_SHARE_DEVICES_FILENAME = 'bot-share-devices.json'

// Migrate these together so device tokens and E2EE material never split across dirs.
export const MOBILE_PAIRING_USERDATA_FILES = [
  DEVICE_REGISTRY_FILENAME,
  E2EE_KEYPAIR_FILENAME
] as const
export const PHONE_CREDENTIAL_OUTBOX_FILENAME = 'bot-share-phone-credential-outbox.json'
export const PUSH_UNREGISTER_OUTBOX_FILENAME = 'mobile-push-unregister-outbox.json'
export const RELAY_REVOKE_OUTBOX_FILENAME = 'mobile-relay-revoke-outbox.json'
export const RELAYED_PHONE_SERVERS_FILENAME = 'relayed-phone-servers.json'
