import { resolveEnvironment } from '../../../../shared/remote-runtime/host-store/runtime-environment-store'
import { RuntimeEnvironmentStoreError } from '../../../../shared/remote-runtime/host-store/runtime-environment-store-records'

/** With `exactId`, a lookup that found another server by name refuses as an unknown one would. */
export function requireExactEnvironmentId<T extends { id: string }>(
  environment: T,
  selector: string,
  exactId: true | undefined
): T {
  if (exactId && environment.id !== selector) {
    throw new RuntimeEnvironmentStoreError('invalid_argument', `Unknown environment: ${selector}`)
  }
  return environment
}

/** `resolveEnvironment`, never by name when `exactId` is set (a relayed call names a saved id). */
export async function resolveExactEnvironment(
  userDataPath: string,
  selector: string,
  exactId: true | undefined
): Promise<Awaited<ReturnType<typeof resolveEnvironment>>> {
  return requireExactEnvironmentId(
    await resolveEnvironment(userDataPath, selector),
    selector,
    exactId
  )
}
