import { z } from 'zod'

export const OptionalUrlSchema = z.preprocess(
  (value) => (value === '' ? undefined : value),
  z.string().url().optional()
)

const CLOUD_ADMIN_REQUIRED_MESSAGE =
  'required for director, cell, and configured combined admin auth'

export function validateCloudAdminEnv(
  value: {
    ORCA_RELAY_ROLE: 'combined' | 'director' | 'cell'
    ORCA_RELAY_CELL_URL?: string
    ORCA_RELAY_ADMIN_AUDIENCE?: string
    ORCA_RELAY_DEPLOY_SERVICE_ACCOUNT?: string
  },
  context: z.RefinementCtx
): void {
  const cloudAdminFields = [
    value.ORCA_RELAY_CELL_URL,
    value.ORCA_RELAY_ADMIN_AUDIENCE,
    value.ORCA_RELAY_DEPLOY_SERVICE_ACCOUNT
  ]
  const configuredCloudAdminFields = cloudAdminFields.filter(Boolean).length
  if (
    value.ORCA_RELAY_ROLE === 'combined' &&
    (configuredCloudAdminFields === 0 || configuredCloudAdminFields === cloudAdminFields.length)
  ) {
    return
  }
  if (!value.ORCA_RELAY_CELL_URL) {
    context.addIssue({
      code: 'custom',
      path: ['ORCA_RELAY_CELL_URL'],
      message: CLOUD_ADMIN_REQUIRED_MESSAGE
    })
  }
  if (!value.ORCA_RELAY_ADMIN_AUDIENCE) {
    context.addIssue({
      code: 'custom',
      path: ['ORCA_RELAY_ADMIN_AUDIENCE'],
      message: CLOUD_ADMIN_REQUIRED_MESSAGE
    })
  }
  if (!value.ORCA_RELAY_DEPLOY_SERVICE_ACCOUNT) {
    context.addIssue({
      code: 'custom',
      path: ['ORCA_RELAY_DEPLOY_SERVICE_ACCOUNT'],
      message: CLOUD_ADMIN_REQUIRED_MESSAGE
    })
  }
}
