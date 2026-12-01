import { applicationHomePath } from '../../../shared/app-lifecycle/identity/application-home'
import { MiotsuCredentialStore } from './miotsu-credential-store'
import { MiotsuConnectionService } from './miotsu-connection-service'

let service: MiotsuConnectionService | null = null

/** The main-process service; it is the only owner of the Miotsu token. */
export function getMiotsuConnectionService(): MiotsuConnectionService {
  service ??= new MiotsuConnectionService({
    store: new MiotsuCredentialStore({ baseDirectory: applicationHomePath() })
  })
  return service
}

export function _resetMiotsuConnectionServiceForTests(): void {
  service = null
}
