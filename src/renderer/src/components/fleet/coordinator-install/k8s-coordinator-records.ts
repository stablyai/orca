import type { CoordinatorInstallForm } from '../../../../../shared/orchestration/coordinator-install/coordinator-install-command'

/** The form each coordinator was installed with, per paired host, so Edit starts from it. A per-device
 *  convenience: without it Edit starts from the defaults. Never holds the pairing link. */
const KEY = 'orca.fleet.k8sCoordinators.v1'

type Records = Record<string, CoordinatorInstallForm>

function isForm(value: unknown): value is CoordinatorInstallForm {
  if (!value || typeof value !== 'object' || !('s3' in value)) {
    return false
  }
  const { s3 } = value
  return (
    'name' in value &&
    typeof value.name === 'string' &&
    'namespace' in value &&
    typeof value.namespace === 'string' &&
    'address' in value &&
    typeof value.address === 'string' &&
    'port' in value &&
    typeof value.port === 'number' &&
    'storageSize' in value &&
    typeof value.storageSize === 'string' &&
    'storageClass' in value &&
    typeof value.storageClass === 'string' &&
    'image' in value &&
    typeof value.image === 'string' &&
    'ha' in value &&
    typeof value.ha === 'boolean' &&
    !!s3 &&
    typeof s3 === 'object' &&
    'endpoint' in s3 &&
    typeof s3.endpoint === 'string' &&
    'bucket' in s3 &&
    typeof s3.bucket === 'string' &&
    'credentialsSecret' in s3 &&
    typeof s3.credentialsSecret === 'string'
  )
}

function readAll(): Records {
  try {
    const parsed: unknown = JSON.parse(localStorage.getItem(KEY) ?? '{}')
    if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) {
      return {}
    }
    return Object.fromEntries(Object.entries(parsed).filter((entry) => isForm(entry[1])))
  } catch {
    return {}
  }
}

export function readK8sCoordinatorRecord(environmentId: string): CoordinatorInstallForm | null {
  return readAll()[environmentId] ?? null
}

export function saveK8sCoordinatorRecord(
  environmentId: string,
  form: CoordinatorInstallForm
): void {
  try {
    localStorage.setItem(KEY, JSON.stringify({ ...readAll(), [environmentId]: form }))
  } catch {
    // Storage unavailable: Edit then starts from the defaults.
  }
}
