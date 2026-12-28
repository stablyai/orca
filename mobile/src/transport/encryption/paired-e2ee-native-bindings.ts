import { NativeModules } from 'react-native'
import { OrcaGzipUtf8Codec } from '../../../modules/orca-gzip-utf8-codec/src/index'
import type { LibsodiumBindings, PairedE2EENativeBindings } from './paired-e2ee-native-codec'

declare global {
  // Installed by react-native-libsodium's native install; unknown until checked.
  var jsi_from_base64_to_arraybuffer: unknown
  var jsi_crypto_secretbox_open_easy: unknown
  var jsi_crypto_secretbox_easy: unknown
  var jsi_to_base64: unknown
  var jsi_crypto_box_keypair: unknown
}

// Load only from app entry; shared/desktop/e2e transport imports must not load native types.
export function loadPairedE2EENativeBindings(): PairedE2EENativeBindings | null {
  const sodium = installLibsodium()
  return sodium && OrcaGzipUtf8Codec ? { codec: OrcaGzipUtf8Codec, sodium } : null
}

// Install JSI directly without the library entry’s logging/per-call wrappers.
function installLibsodium(): LibsodiumBindings | null {
  const libsodium: { install?: unknown } | undefined = NativeModules.Libsodium
  if (typeof libsodium?.install !== 'function') {
    return null
  }
  libsodium.install()
  const fromBase64 = globalThis.jsi_from_base64_to_arraybuffer
  const toBase64 = globalThis.jsi_to_base64
  const secretboxOpen = globalThis.jsi_crypto_secretbox_open_easy
  const secretboxSeal = globalThis.jsi_crypto_secretbox_easy
  const boxKeyPair = globalThis.jsi_crypto_box_keypair
  if (
    typeof fromBase64 !== 'function' ||
    typeof toBase64 !== 'function' ||
    typeof secretboxOpen !== 'function' ||
    typeof secretboxSeal !== 'function'
  ) {
    return null
  }
  return {
    fromBase64: (value, variant) => arrayBufferOf(fromBase64(value, variant)),
    toBase64: (value, variant) => stringOf(toBase64(value, variant)),
    secretboxOpen: (box, nonce, key) => arrayBufferOf(secretboxOpen(box, nonce, key)),
    secretboxSeal: (message, nonce, key) => arrayBufferOf(secretboxSeal(message, nonce, key)),
    ...(typeof boxKeyPair === 'function'
      ? {
          boxKeyPair: () => {
            const pair: unknown = boxKeyPair()
            if (
              typeof pair !== 'object' ||
              pair === null ||
              !('publicKey' in pair) ||
              !('secretKey' in pair)
            ) {
              throw new TypeError('libsodium returned an invalid box keypair')
            }
            return {
              publicKey: arrayBufferOf(pair.publicKey),
              secretKey: arrayBufferOf(pair.secretKey)
            }
          }
        }
      : {})
  }
}

function arrayBufferOf(value: unknown): ArrayBuffer {
  if (!(value instanceof ArrayBuffer)) {
    throw new TypeError('libsodium returned something other than an ArrayBuffer')
  }
  return value
}

function stringOf(value: unknown): string {
  if (typeof value !== 'string') {
    throw new TypeError('libsodium returned something other than a string')
  }
  return value
}
