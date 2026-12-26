import { getAppEnvironment } from '../../shared/app-lifecycle/app-environment'

export function resolveOrcaVersion(): string {
  try {
    return getAppEnvironment().getVersion() || process.env.npm_package_version || 'unknown'
  } catch {
    return process.env.npm_package_version ?? 'unknown'
  }
}

export function diagnosticsJson(bundle: object) {
  return { json: JSON.stringify(bundle, null, 2) }
}
