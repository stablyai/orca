import { getDefaultSettings } from '../../../../shared/orca-profiles/constants'
import type { UiLanguage } from '../../../../shared/i18n/ui-language'
import { defineFixture } from '../../component-fixtures/component-fixture'
import { WslMoveResultBody } from './WslMoveResultBody'

const blocker = { kind: 'unverifiable' as const, ids: ['pane'], actions: ['wait' as const] }

const leftAsleep = (uiLanguage: UiLanguage, width: number) =>
  defineFixture({
    width,
    store: { settings: { ...getDefaultSettings('/tmp'), uiLanguage } },
    render: () => (
      <WslMoveResultBody
        distro="Ubuntu"
        result={{
          outcome: 'refused',
          code: 'wsl_move_terminals_blocked',
          blockers: [blocker],
          putToSleepWorkspaceIds: ['workspace']
        }}
        blockers={[{ blocker, projects: [{ kind: 'repo', id: 'api', name: 'api' }] }]}
        reload="idle"
        onReload={() => undefined}
        onReview={() => undefined}
        onClose={() => undefined}
      />
    )
  })

export const refusedLeftAsleep = leftAsleep('en', 464)
export const refusedLeftAsleepGerman = leftAsleep('de', 340)
