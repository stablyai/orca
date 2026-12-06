type CnbReviewTokenReader = () => string | null | Promise<string | null>
type CnbReviewCredentialManagement = {
  read: CnbReviewTokenReader
  save(token: string): Promise<void>
  clear(): Promise<void>
}

let readToken: CnbReviewTokenReader = () => null
let management: CnbReviewCredentialManagement | null = null
let revision = 0

export function setCnbReviewTokenReader(reader: CnbReviewTokenReader): void {
  readToken = reader
}

export async function getCnbReviewToken(): Promise<string | null> {
  return readToken()
}

export function setCnbReviewCredentialManagement(value: CnbReviewCredentialManagement): void {
  management = value
  setCnbReviewTokenReader(value.read)
}

export function getCnbReviewCredentialRevision(): number {
  return revision
}

export function advanceCnbReviewCredentialRevision(): void {
  revision += 1
}

export function cnbReviewCredentialSetupHint(): string {
  return management
    ? 'Update CNB access on the server with `orca account cnb set` (token on stdin).'
    : 'Update CNB access in Settings > Integrations.'
}

export async function saveHostCnbReviewToken(token: string): Promise<void> {
  await modifyCredential((host) => host.save(token))
}

export async function clearHostCnbReviewToken(): Promise<void> {
  await modifyCredential((host) => host.clear())
}

async function modifyCredential(
  modify: (host: CnbReviewCredentialManagement) => Promise<void>
): Promise<void> {
  if (!management) {
    throw new Error(cnbReviewCredentialSetupHint())
  }
  try {
    await modify(management)
  } finally {
    // A storage error can arrive after publication. Retire cached answers in either case.
    advanceCnbReviewCredentialRevision()
  }
}
