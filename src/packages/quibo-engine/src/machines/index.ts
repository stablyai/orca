import {
  notImplemented,
  type Authenticator,
  type EngineContext,
  type MachineService
} from '../contracts'

export function createMachineService(_context: EngineContext): MachineService {
  return notImplemented<MachineService>('machines')
}

export function createAuthenticator(_context: EngineContext): Authenticator {
  return notImplemented<Authenticator>('machines.authenticator')
}
