import type { X509Certificate } from 'node:crypto'

/**
 * Checks Chromium would apply had the proxy CA been in the OS trust store. Overriding
 * ERR_CERT_AUTHORITY_INVALID also clears lower-ranked errors Chromium masked behind it
 * (weak signature, weak key, name constraint violation), so they are re-checked here.
 */
export type ProxyCaPathPolicyFailure =
  | 'malformed'
  | 'weak-signature'
  | 'weak-key'
  | 'path-length'
  | 'name-constraints'

const WEAK_SIGNATURE_OIDS = new Set([
  '1.2.840.113549.1.1.2', // md2WithRSAEncryption
  '1.2.840.113549.1.1.3', // md4WithRSAEncryption
  '1.2.840.113549.1.1.4', // md5WithRSAEncryption
  '1.2.840.113549.1.1.5', // sha1WithRSAEncryption
  '1.3.14.3.2.29', // sha1WithRSASignature (OIW)
  '1.2.840.10045.4.1', // ecdsa-with-SHA1
  '1.2.840.10040.4.3' // dsa-with-sha1
])
const MIN_RSA_MODULUS_BITS = 2048
const ALLOWED_EC_CURVES = new Set(['prime256v1', 'secp384r1', 'secp521r1'])

const OID_BASIC_CONSTRAINTS = '2.5.29.19'
const OID_NAME_CONSTRAINTS = '2.5.29.30'
const OID_SUBJECT_ALT_NAME = '2.5.29.17'
const TAG_SEQUENCE = 0x30
const TAG_EXTENSIONS = 0xa3
const TAG_DNS_NAME = 0x82
const TAG_IP_ADDRESS = 0x87

type Tlv = { tag: number; start: number; end: number }

class MalformedDerError extends Error {}

function readTlv(buf: Buffer, offset: number, limit: number): Tlv {
  if (offset + 2 > limit) {
    throw new MalformedDerError()
  }
  const tag = buf[offset]!
  let length = buf[offset + 1]!
  let start = offset + 2
  if (length & 0x80) {
    const lengthBytes = length & 0x7f
    if (lengthBytes === 0 || lengthBytes > 4 || start + lengthBytes > limit) {
      throw new MalformedDerError()
    }
    length = 0
    for (let i = 0; i < lengthBytes; i += 1) {
      length = length * 256 + buf[start + i]!
    }
    start += lengthBytes
  }
  const end = start + length
  if (end > limit) {
    throw new MalformedDerError()
  }
  return { tag, start, end }
}

function childrenOf(buf: Buffer, parent: Tlv): Tlv[] {
  const out: Tlv[] = []
  for (let offset = parent.start; offset < parent.end;) {
    const child = readTlv(buf, offset, parent.end)
    out.push(child)
    offset = child.end
  }
  return out
}

function decodeOid(bytes: Buffer): string {
  if (!bytes.length) {
    throw new MalformedDerError()
  }
  const parts: number[] = []
  let value = 0
  for (const byte of bytes) {
    value = value * 128 + (byte & 0x7f)
    if (!(byte & 0x80)) {
      parts.push(value)
      value = 0
    }
  }
  const [first = 0, ...rest] = parts
  const head = first < 80 ? [Math.floor(first / 40), first % 40] : [2, first - 80]
  return [...head, ...rest].join('.')
}

/** Extension OID → DER value bytes. Throws MalformedDerError on any structural problem. */
function readExtensions(raw: Buffer): Map<string, Buffer> {
  const certificate = readTlv(raw, 0, raw.length)
  const [tbs] = childrenOf(raw, certificate)
  if (!tbs || tbs.tag !== TAG_SEQUENCE) {
    throw new MalformedDerError()
  }
  const extensions = new Map<string, Buffer>()
  const wrapper = childrenOf(raw, tbs).find((field) => field.tag === TAG_EXTENSIONS)
  if (!wrapper) {
    return extensions
  }
  const [list] = childrenOf(raw, wrapper)
  if (!list || list.tag !== TAG_SEQUENCE) {
    throw new MalformedDerError()
  }
  for (const extension of childrenOf(raw, list)) {
    const fields = childrenOf(raw, extension)
    const oidField = fields[0]
    const valueField = fields.at(-1)
    if (!oidField || oidField.tag !== 0x06 || !valueField || valueField.tag !== 0x04) {
      throw new MalformedDerError()
    }
    const oid = decodeOid(raw.subarray(oidField.start, oidField.end))
    if (extensions.has(oid)) {
      throw new MalformedDerError()
    }
    extensions.set(oid, raw.subarray(valueField.start, valueField.end))
  }
  return extensions
}

function readPathLength(value: Buffer | undefined): number | null {
  if (!value) {
    return null
  }
  const sequence = readTlv(value, 0, value.length)
  const integer = childrenOf(value, sequence).find((field) => field.tag === 0x02)
  if (!integer) {
    return null
  }
  const bytes = value.subarray(integer.start, integer.end)
  if (!bytes.length || bytes.length > 4 || bytes[0]! & 0x80) {
    throw new MalformedDerError()
  }
  return bytes.reduce((acc, byte) => acc * 256 + byte, 0)
}

type GeneralNames = { dns: string[]; ips: Buffer[]; other: number }

function readGeneralNames(buf: Buffer, nodes: readonly Tlv[]): GeneralNames {
  const names: GeneralNames = { dns: [], ips: [], other: 0 }
  for (const node of nodes) {
    if (node.tag === TAG_DNS_NAME) {
      names.dns.push(buf.toString('ascii', node.start, node.end).toLowerCase().replace(/\.$/, ''))
    } else if (node.tag === TAG_IP_ADDRESS) {
      names.ips.push(buf.subarray(node.start, node.end))
    } else {
      names.other += 1
    }
  }
  return names
}

function readSubtrees(value: Buffer, tag: number): GeneralNames {
  const sequence = readTlv(value, 0, value.length)
  const subtrees = childrenOf(value, sequence).find((field) => field.tag === tag)
  if (!subtrees) {
    return { dns: [], ips: [], other: 0 }
  }
  // Each GeneralSubtree is SEQUENCE { base GeneralName, minimum [0], maximum [1] }.
  const bases = childrenOf(value, subtrees).map((subtree) => {
    const [base] = childrenOf(value, subtree)
    if (!base) {
      throw new MalformedDerError()
    }
    return base
  })
  return readGeneralNames(value, bases)
}

function dnsWithin(name: string, constraint: string): boolean {
  const normalized = constraint.toLowerCase().replace(/\.$/, '')
  if (!normalized) {
    return true
  }
  if (normalized.startsWith('.')) {
    return name.endsWith(normalized)
  }
  return name === normalized || name.endsWith(`.${normalized}`)
}

/** A wildcard SAN covers every name under its base, so any excluded subtree inside it matches. */
function dnsExcluded(name: string, constraint: string): boolean {
  if (dnsWithin(name, constraint)) {
    return true
  }
  if (!name.startsWith('*.')) {
    return false
  }
  const base = name.slice(2)
  const excluded = constraint.toLowerCase().replace(/\.$/, '').replace(/^\./, '')
  return excluded.endsWith(`.${base}`)
}

function ipWithin(ip: Buffer, constraint: Buffer): boolean {
  if (constraint.length !== ip.length * 2) {
    return false
  }
  for (let i = 0; i < ip.length; i += 1) {
    const mask = constraint[ip.length + i]!
    if ((ip[i]! & mask) !== (constraint[i]! & mask)) {
      return false
    }
  }
  return true
}

function violatesNameConstraints(value: Buffer, certNames: GeneralNames): boolean {
  const permitted = readSubtrees(value, 0xa0)
  const excluded = readSubtrees(value, 0xa1)
  // Fail closed on constraint types this verifier cannot evaluate (directoryName, rfc822Name, URI).
  if (permitted.other > 0 || excluded.other > 0) {
    return true
  }
  for (const constraint of [...permitted.ips, ...excluded.ips]) {
    if (constraint.length !== 8 && constraint.length !== 32) {
      throw new MalformedDerError()
    }
  }
  for (const name of certNames.dns) {
    if (permitted.dns.length && !permitted.dns.some((c) => dnsWithin(name, c))) {
      return true
    }
    if (excluded.dns.some((c) => dnsExcluded(name, c))) {
      return true
    }
  }
  for (const ip of certNames.ips) {
    if (permitted.ips.length && !permitted.ips.some((c) => ipWithin(ip, c))) {
      return true
    }
    if (excluded.ips.some((c) => ipWithin(ip, c))) {
      return true
    }
  }
  return false
}

function hasWeakKey(cert: X509Certificate): boolean {
  try {
    const key = cert.publicKey
    const details = key.asymmetricKeyDetails
    if (key.asymmetricKeyType === 'rsa' || key.asymmetricKeyType === 'rsa-pss') {
      return (details?.modulusLength ?? 0) < MIN_RSA_MODULUS_BITS
    }
    if (key.asymmetricKeyType === 'ec') {
      return !ALLOWED_EC_CURVES.has(details?.namedCurve ?? '')
    }
    return true
  } catch {
    return true
  }
}

function readSanNames(extensions: Map<string, Buffer>): GeneralNames {
  const value = extensions.get(OID_SUBJECT_ALT_NAME)
  if (!value) {
    return { dns: [], ips: [], other: 0 }
  }
  return readGeneralNames(value, childrenOf(value, readTlv(value, 0, value.length)))
}

/** Issuer and subject Name are byte-identical (RFC 5280 self-issued, e.g. a key rollover CA). */
function isSelfIssued(raw: Buffer): boolean {
  const [tbs] = childrenOf(raw, readTlv(raw, 0, raw.length))
  const fields = tbs ? childrenOf(raw, tbs) : []
  // TBS: [0] version (optional), serial, signature, issuer, validity, subject, ...
  const first = fields[0]?.tag === 0xa0 ? 1 : 0
  const issuer = fields[first + 2]
  const subject = fields[first + 4]
  if (!issuer || !subject) {
    throw new MalformedDerError()
  }
  return raw.subarray(issuer.start, issuer.end).equals(raw.subarray(subject.start, subject.end))
}

function readSignatureOid(cert: X509Certificate): string {
  // Why: X509Certificate.signatureAlgorithmOid only exists from Node 24.9; read the DER otherwise.
  if (typeof cert.signatureAlgorithmOid === 'string') {
    return cert.signatureAlgorithmOid
  }
  const raw = cert.raw
  const [, algorithm] = childrenOf(raw, readTlv(raw, 0, raw.length))
  const [oidField] = algorithm?.tag === TAG_SEQUENCE ? childrenOf(raw, algorithm) : []
  if (!oidField || oidField.tag !== 0x06) {
    throw new MalformedDerError()
  }
  return decodeOid(raw.subarray(oidField.start, oidField.end))
}

/**
 * `path` is leaf first and ends with the configured anchor. Returns the first violated policy,
 * or null when the path would also pass Chromium's checks with the anchor in the OS store.
 */
export function checkProxyCaPathPolicy(
  path: readonly X509Certificate[]
): ProxyCaPathPolicyFailure | null {
  try {
    // The anchor's own signature is never checked: it is trusted by configuration, as in Chromium.
    if (path.slice(0, -1).some((cert) => WEAK_SIGNATURE_OIDS.has(readSignatureOid(cert)))) {
      return 'weak-signature'
    }
    if (path.some(hasWeakKey)) {
      return 'weak-key'
    }
    const extensions = path.map((cert) => readExtensions(cert.raw))
    const names = extensions.map(readSanNames)
    const selfIssued = path.map((cert) => isSelfIssued(cert.raw))
    for (let index = 1; index < path.length; index += 1) {
      const pathLength = readPathLength(extensions[index]!.get(OID_BASIC_CONSTRAINTS))
      // Non-self-issued intermediates between this CA and the leaf (RFC 5280 4.2.1.9, 6.1.4(l)).
      const below = selfIssued.slice(1, index).filter((issued) => !issued).length
      if (pathLength !== null && below > pathLength) {
        return 'path-length'
      }
      const nameConstraints = extensions[index]!.get(OID_NAME_CONSTRAINTS)
      // Constraints bind the leaf and every non-self-issued intermediate below (RFC 5280 6.1.3(b)).
      const bound = names.slice(0, index).filter((_, j) => j === 0 || !selfIssued[j])
      if (nameConstraints && bound.some((n) => violatesNameConstraints(nameConstraints, n))) {
        return 'name-constraints'
      }
    }
  } catch (error) {
    if (error instanceof MalformedDerError) {
      return 'malformed'
    }
    throw error
  }
  return null
}
