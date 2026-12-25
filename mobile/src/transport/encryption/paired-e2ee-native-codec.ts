// Move frame seal/decode and bundle gunzip/brotli off Hermes’s JS thread when native bindings are available.
export type PairedE2EENativeCodec = {
  /** Canonical padded base64 only; null for anything else, including what `atob` forgives. */
  decodeBase64(value: string): Uint8Array | null
  /** Standard padded base64. */
  encodeBase64(bytes: Uint8Array): string
  /** XSalsa20-Poly1305 secretbox open; null for a box that fails authentication. */
  openSecretbox(box: Uint8Array, nonce: Uint8Array, key: Uint8Array): Uint8Array | null
  /** XSalsa20-Poly1305 secretbox seal, byte-identical to tweetnacl's `secretbox`. */
  sealSecretbox(message: Uint8Array, nonce: Uint8Array, key: Uint8Array): Uint8Array
  /** Native Curve25519 keypair generation; avoids interpreted JS scalar mult on Hermes. */
  generateBoxKeyPair?: () => { publicKey: Uint8Array; secretKey: Uint8Array }
  /** Throws on a body that is not one well-formed gzip member. See orca-gzip-utf8-codec. */
  gunzip(input: Uint8Array, outputLimit: number): Uint8Array
  /** Off the JS thread; Hermes has no brotli, so there is no JS fallback. */
  brotliDecompress(input: Uint8Array, outputLimit: number): Promise<Uint8Array<ArrayBuffer>>
  /** Null where only TextDecoder's replacement or BOM rules give the answer, or native failed. */
  decodeUtf8(input: Uint8Array): string | null
}

export type LibsodiumBindings = {
  fromBase64: (value: string, variant: number) => ArrayBuffer
  toBase64: (value: ArrayBuffer, variant: number) => string
  secretboxOpen: (box: ArrayBuffer, nonce: ArrayBuffer, key: ArrayBuffer) => ArrayBuffer
  secretboxSeal: (message: ArrayBuffer, nonce: ArrayBuffer, key: ArrayBuffer) => ArrayBuffer
  boxKeyPair?: () => { publicKey: ArrayBuffer; secretKey: ArrayBuffer }
}

export type PairedE2EENativeBindings = {
  codec: {
    gunzip(input: Uint8Array, outputLimit: number): Uint8Array
    decodeUtf8(input: Uint8Array): string | null
    brotliDecompress(input: Uint8Array, outputLimit: number): Promise<Uint8Array<ArrayBuffer>>
  }
  sodium: LibsodiumBindings
}

// libsodium's sodium_base64_VARIANT_ORIGINAL: the standard alphabet, padded.
const SODIUM_BASE64_ORIGINAL = 1
const SECRETBOX_MAC_BYTES = 16

// A box sealed by tweetnacl under key 0..31 and nonce 0..23, and a gzip member, both of "ok".
const PROBE_BOX_BASE64 = 'sqQBX9c2fQaZ4F6j8gHDpjGU'
const PROBE_GZIP_BASE64 = 'H4sIAAAAAAAAE8vPBgBH3dx5AgAAAA=='

let loadBindings: (() => PairedE2EENativeBindings | null) | null = null
let detected: PairedE2EENativeCodec | null | undefined

// Inject from app entry so shared/desktop/e2e imports never load native modules or globals.
export function providePairedE2EENativeBindings(load: () => PairedE2EENativeBindings | null): void {
  loadBindings = load
  // Why: a lookup that ran before this must not pin the JS path for the whole run.
  detected = undefined
}

// Probe once and use JS fallback if bindings are absent, incomplete or incompatible.
export function pairedE2EENativeCodec(): PairedE2EENativeCodec | null {
  if (detected === undefined) {
    detected = detectPairedE2EENativeCodec()
  }
  return detected
}

function detectPairedE2EENativeCodec(): PairedE2EENativeCodec | null {
  try {
    const bindings = loadBindings?.() ?? null
    if (!bindings) {
      return null
    }
    const { codec: module, sodium } = bindings
    const codec: PairedE2EENativeCodec = {
      decodeBase64: (value) => {
        // Why: libsodium sizes its output from the input, and an empty one has nothing to size.
        if (value.length === 0) {
          return new Uint8Array(0)
        }
        try {
          return new Uint8Array(sodium.fromBase64(value, SODIUM_BASE64_ORIGINAL))
        } catch {
          return null
        }
      },
      // Why: like decodeBase64, never hand libsodium a zero-length buffer.
      encodeBase64: (bytes) =>
        bytes.length === 0 ? '' : sodium.toBase64(wholeBuffer(bytes), SODIUM_BASE64_ORIGINAL),
      openSecretbox: (box, nonce, key) => {
        // Why: libsodium's output length underflows below the MAC length and crashes the app.
        if (box.length < SECRETBOX_MAC_BYTES) {
          return null
        }
        try {
          return new Uint8Array(
            sodium.secretboxOpen(wholeBuffer(box), wholeBuffer(nonce), wholeBuffer(key))
          )
        } catch {
          // libsodium throws where tweetnacl returns null: a forged or corrupted box.
          return null
        }
      },
      sealSecretbox: (message, nonce, key) =>
        new Uint8Array(
          sodium.secretboxSeal(wholeBuffer(message), wholeBuffer(nonce), wholeBuffer(key))
        ),
      ...(sodium.boxKeyPair && probeBoxKeyPair(sodium.boxKeyPair)
        ? {
            generateBoxKeyPair: () => {
              const pair = sodium.boxKeyPair!()
              return {
                publicKey: new Uint8Array(pair.publicKey),
                secretKey: new Uint8Array(pair.secretKey)
              }
            }
          }
        : {}),
      gunzip: (input, outputLimit) => module.gunzip(input, outputLimit),
      brotliDecompress: (input, outputLimit) => module.brotliDecompress(input, outputLimit),
      decodeUtf8: (input) => {
        // Why: the frame is already open and the counter advanced, so a throw here must not drop it.
        try {
          return module.decodeUtf8(input)
        } catch {
          return null
        }
      }
    }
    return answersProbe(codec) ? codec : null
  } catch {
    return null
  }
}

function probeBoxKeyPair(boxKeyPair: NonNullable<LibsodiumBindings['boxKeyPair']>): boolean {
  try {
    const pair = boxKeyPair()
    return pair.publicKey.byteLength === 32 && pair.secretKey.byteLength === 32
  } catch {
    return false
  }
}

function answersProbe(codec: PairedE2EENativeCodec): boolean {
  const box = codec.decodeBase64(PROBE_BOX_BASE64)
  const gzip = codec.decodeBase64(PROBE_GZIP_BASE64)
  if (!box || !gzip) {
    return false
  }
  const key = Uint8Array.from({ length: 32 }, (_, index) => index)
  const nonce = Uint8Array.from({ length: 24 }, (_, index) => index)
  const opened = codec.openSecretbox(box, nonce, key)
  return (
    opened !== null &&
    codec.encodeBase64(codec.sealSecretbox(opened, nonce, key)) === PROBE_BOX_BASE64 &&
    codec.decodeUtf8(opened) === 'ok' &&
    codec.decodeUtf8(codec.gunzip(gzip, 3)) === 'ok' &&
    codec.decodeBase64('b2s=') !== null &&
    codec.decodeBase64('b2t=') === null
  )
}

/** libsodium reads whole ArrayBuffers, so a view into a larger one is copied out first. */
function wholeBuffer(view: Uint8Array): ArrayBuffer {
  const { buffer } = view
  if (
    buffer instanceof ArrayBuffer &&
    view.byteOffset === 0 &&
    view.byteLength === buffer.byteLength
  ) {
    return buffer
  }
  return view.slice().buffer
}
