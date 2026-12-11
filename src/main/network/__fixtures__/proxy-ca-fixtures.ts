import {
  createPublicKey,
  generateKeyPairSync,
  randomBytes,
  sign,
  type KeyObject
} from 'node:crypto'
import { mkdtempSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import {
  dnCn,
  encodeNameConstraintsExtension,
  encodeSanExtension,
  oid,
  signatureAlgorithm,
  tlv,
  type TestNameConstraints
} from './der-test-encoding'

/** Uses os.tmpdir(), falling back to Windows Local Temp when invoked inside an Orca agent session whose TEMP sits under AppData/Roaming/orca. */
export function createProxyCaTempDir(prefix: string): string {
  const defaultTemp = tmpdir()
  const base =
    process.platform === 'win32' &&
    /[/\\]appdata[/\\]roaming[/\\]orca([/\\]|$)/i.test(defaultTemp) &&
    process.env.LOCALAPPDATA
      ? join(process.env.LOCALAPPDATA, 'Temp')
      : defaultTemp
  return mkdtempSync(join(base, prefix))
}

export type IssuedTestCert = {
  subjectCn: string
  key: string
  cert: string
  privateKey: KeyObject
}

export function issueCert(options: {
  subjectCn: string
  issuer?: IssuedTestCert
  isCa: boolean
  notBefore?: string
  notAfter?: string
  dnsNames?: readonly string[]
  ipAddresses?: readonly string[]
  /** RSA with the given modulus instead of the default P-256 key. */
  rsaModulusBits?: number
  signatureHash?: 'sha256' | 'sha1'
  pathLength?: number
  nameConstraints?: TestNameConstraints
  /** Reuses this key pair instead of generating one, e.g. for a renewed CA certificate. */
  privateKey?: KeyObject
}): IssuedTestCert {
  const { publicKey, privateKey } = options.privateKey
    ? { publicKey: createPublicKey(options.privateKey), privateKey: options.privateKey }
    : options.rsaModulusBits
      ? generateKeyPairSync('rsa', { modulusLength: options.rsaModulusBits })
      : generateKeyPairSync('ec', { namedCurve: 'prime256v1' })
  const signingKey = options.issuer ? options.issuer.privateKey : privateKey
  const issuerDn = dnCn(options.issuer ? options.issuer.subjectCn : options.subjectCn)
  const subjectDn = dnCn(options.subjectCn)

  const serial = randomBytes(8)
  serial[0] = (serial[0]! & 0x7f) | 0x01

  const signatureHash = options.signatureHash ?? 'sha256'
  const alg = signatureAlgorithm(signingKey, signatureHash)
  const validity = tlv(
    0x30,
    tlv(0x17, Buffer.from(options.notBefore ?? '200101000000Z', 'ascii')),
    tlv(0x17, Buffer.from(options.notAfter ?? '491231235959Z', 'ascii'))
  )

  const pathLength =
    options.pathLength === undefined ? [] : [tlv(0x02, Buffer.from([options.pathLength]))]
  const basicConstraintsVal = options.isCa
    ? tlv(0x30, Buffer.from([0x01, 0x01, 0xff]), ...pathLength)
    : tlv(0x30)
  const basicConstraints = tlv(
    0x30,
    oid('2.5.29.19'),
    Buffer.from([0x01, 0x01, 0xff]),
    tlv(0x04, basicConstraintsVal)
  )
  const keyUsageBits = options.isCa
    ? tlv(0x03, Buffer.from([0x01, 0x06]))
    : tlv(0x03, Buffer.from([0x05, 0xa0]))
  const keyUsage = tlv(
    0x30,
    oid('2.5.29.15'),
    Buffer.from([0x01, 0x01, 0xff]),
    tlv(0x04, keyUsageBits)
  )

  const extensionList = [basicConstraints, keyUsage]
  const dnsNames = options.dnsNames ?? []
  const ipAddresses = options.ipAddresses ?? []
  if (dnsNames.length > 0 || ipAddresses.length > 0) {
    extensionList.push(encodeSanExtension(dnsNames, ipAddresses))
  }
  if (options.nameConstraints) {
    extensionList.push(encodeNameConstraintsExtension(options.nameConstraints))
  }

  const tbs = tlv(
    0x30,
    tlv(0xa0, tlv(0x02, Buffer.from([2]))),
    tlv(0x02, serial),
    alg,
    issuerDn,
    validity,
    subjectDn,
    publicKey.export({ type: 'spki', format: 'der' }),
    tlv(0xa3, tlv(0x30, ...extensionList))
  )

  const signature = sign(signatureHash, tbs, signingKey)
  const der = tlv(0x30, tbs, alg, tlv(0x03, Buffer.from([0]), signature))
  const cert = `-----BEGIN CERTIFICATE-----\n${der
    .toString('base64')
    .match(/.{1,64}/g)!
    .join('\n')}\n-----END CERTIFICATE-----\n`

  return {
    subjectCn: options.subjectCn,
    key: String(privateKey.export({ type: 'pkcs8', format: 'pem' })),
    cert,
    privateKey
  }
}

export type ProxyCaTestPki = ReturnType<typeof createProxyCaTestPki>

export function createProxyCaTestPki() {
  const proxyCa = issueCert({ subjectCn: 'Orca Test Proxy CA', isCa: true })
  const leaf = issueCert({
    subjectCn: 'api.example.com',
    issuer: proxyCa,
    isCa: false,
    dnsNames: ['api.example.com']
  })
  const ipLeaf = issueCert({
    subjectCn: '127.0.0.1',
    issuer: proxyCa,
    isCa: false,
    ipAddresses: ['127.0.0.1', '::1']
  })
  const expiredLeaf = issueCert({
    subjectCn: 'api.example.com',
    issuer: proxyCa,
    isCa: false,
    notBefore: '200101000000Z',
    notAfter: '210101000000Z',
    dnsNames: ['api.example.com']
  })
  const futureLeaf = issueCert({
    subjectCn: 'api.example.com',
    issuer: proxyCa,
    isCa: false,
    notBefore: '450101000000Z',
    notAfter: '491231235959Z',
    dnsNames: ['api.example.com']
  })
  const cnOnlyLeaf = issueCert({
    subjectCn: 'api.example.com',
    issuer: proxyCa,
    isCa: false
  })

  const rootCa = issueCert({ subjectCn: 'Orca Test Root CA', isCa: true })
  const intermediateCa = issueCert({
    subjectCn: 'Orca Test Intermediate CA',
    issuer: rootCa,
    isCa: true
  })
  const chainedLeaf = issueCert({
    subjectCn: 'api.example.com',
    issuer: intermediateCa,
    isCa: false,
    dnsNames: ['api.example.com']
  })

  const expiredIntermediateCa = issueCert({
    subjectCn: 'Orca Test Expired Intermediate CA',
    issuer: rootCa,
    isCa: true,
    notBefore: '200101000000Z',
    notAfter: '210101000000Z'
  })
  const leafUnderExpiredIntermediate = issueCert({
    subjectCn: 'api.example.com',
    issuer: expiredIntermediateCa,
    isCa: false,
    dnsNames: ['api.example.com']
  })

  const nonCaIntermediate = issueCert({
    subjectCn: 'Orca Test Non-CA Intermediate',
    issuer: rootCa,
    isCa: false
  })
  const leafUnderNonCaIntermediate = issueCert({
    subjectCn: 'api.example.com',
    issuer: nonCaIntermediate,
    isCa: false,
    dnsNames: ['api.example.com']
  })

  const unrelatedCa = issueCert({ subjectCn: 'Orca Test Unrelated CA', isCa: true })
  const rogueLeaf = issueCert({
    subjectCn: 'api.example.com',
    issuer: unrelatedCa,
    isCa: false,
    dnsNames: ['api.example.com']
  })

  const expiredCa = issueCert({
    subjectCn: 'Orca Test Expired Proxy CA',
    isCa: true,
    notBefore: '200101000000Z',
    notAfter: '210101000000Z'
  })
  const leafUnderExpiredCa = issueCert({
    subjectCn: 'api.example.com',
    issuer: expiredCa,
    isCa: false,
    dnsNames: ['api.example.com']
  })

  return {
    proxyCa,
    leaf,
    ipLeaf,
    expiredLeaf,
    futureLeaf,
    cnOnlyLeaf,
    rootCa,
    intermediateCa,
    chainedLeaf,
    expiredIntermediateCa,
    leafUnderExpiredIntermediate,
    nonCaIntermediate,
    leafUnderNonCaIntermediate,
    unrelatedCa,
    rogueLeaf,
    expiredCa,
    leafUnderExpiredCa
  }
}
