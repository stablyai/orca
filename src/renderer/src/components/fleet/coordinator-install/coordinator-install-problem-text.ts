import type { useTranslate } from '@/i18n/use-translate'
import type { CoordinatorInstallField } from '../../../../../shared/orchestration/coordinator-install/coordinator-install-command'

/** Why a field blocks the command, in the UI language. */
export function coordinatorInstallProblemText(
  field: CoordinatorInstallField,
  t: ReturnType<typeof useTranslate>
): string {
  switch (field) {
    case 'name':
      return t(
        'fleet.coordinatorInstall.problem.name',
        'Lowercase letters, digits and dashes; at most 40 characters.'
      )
    case 'namespace':
      return t(
        'fleet.coordinatorInstall.problem.namespace',
        'Lowercase letters, digits and dashes; at most 63 characters.'
      )
    case 'address':
      return t(
        'fleet.coordinatorInstall.problem.address',
        'The private IP address hosts, clients and pool members use to reach the coordinator.'
      )
    case 'port':
      return t('fleet.coordinatorInstall.problem.port', 'A port from 1 to 65535.')
    case 'storageSize':
      return t('fleet.coordinatorInstall.problem.storageSize', 'A size such as 20Gi.')
    case 'storageClass':
      return t(
        'fleet.coordinatorInstall.problem.storageClass',
        'A storage class name, or empty for the cluster default.'
      )
    case 'image':
      return t(
        'fleet.coordinatorInstall.problem.image',
        'An image pinned by digest: repository@sha256:<64 hex>.'
      )
    case 's3.endpoint':
      return t('fleet.coordinatorInstall.problem.s3Endpoint', 'The S3-compatible endpoint URL.')
    case 's3.bucket':
      return t('fleet.coordinatorInstall.problem.s3Bucket', 'A bucket name.')
    case 's3.credentialsSecret':
      return t(
        'fleet.coordinatorInstall.problem.s3Secret',
        'The Secret holding AWS_ACCESS_KEY_ID and AWS_SECRET_ACCESS_KEY.'
      )
  }
}
