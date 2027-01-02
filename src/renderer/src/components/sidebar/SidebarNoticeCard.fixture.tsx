import type { ReactNode } from 'react'
import { i18n, loadRendererUiLanguage } from '@/i18n/i18n'
import type { AppState } from '@/store/types'
import { MIN_SIDEBAR_WIDTH } from '#shared/ui-chrome/window-chrome-ui-state-parse'
import { createGlobalSettingsFixture } from '#shared/settings/global-settings-test-fixture'
import { defineFixture } from '../../component-fixtures/component-fixture'
import { WslDriveRuntimeProjectAsk } from '../wsl-drive-project/WslDriveRuntimeProjectAsk'
import { WslBridgeMovePromptCard } from '../wsl-move/sidebar-prompts/WslBridgeMovePrompts'
import { WslBridgeRemovalNoticeCard } from '../wsl-move/sidebar-prompts/WslBridgeRemovalNotices'

const WIDE = 400
const PROJECT = 'billing_reconciliation_worker_for_europe_and_asia'
const DISTRO = 'Ubuntu-24.04-company-development-image'

type Step = 'ask' | 'confirm' | 'added'
type Language = 'en' | 'de' | 'ru'

const nextFrame = (): Promise<number> => new Promise(requestAnimationFrame)

function assertNothingOverflows(frame: HTMLElement): void {
  const card = frame.querySelector('section')?.getBoundingClientRect()
  if (!card) {
    throw new Error('The card did not render')
  }
  for (const element of frame.querySelectorAll<HTMLElement>('section p, section button')) {
    const { left, right } = element.getBoundingClientRect()
    if (left < card.left || right > card.right || element.scrollWidth > element.clientWidth + 1) {
      throw new Error(`"${element.textContent}" overflows the card`)
    }
  }
}

async function clickButton(frame: HTMLElement, label: string): Promise<void> {
  const button = [...frame.querySelectorAll('button')].find((entry) =>
    entry.textContent?.startsWith(label)
  )
  if (!button) {
    throw new Error(`No "${label}" button`)
  }
  button.click()
  await nextFrame()
  await nextFrame()
}

function card(
  width: number,
  render: () => ReactNode,
  { language = 'en', step = 'ask' }: { language?: Language; step?: Step } = {}
) {
  return defineFixture({
    width,
    store: {
      settings: createGlobalSettingsFixture({ uiLanguage: language }),
      projects: [
        {
          id: 'p',
          displayName: PROJECT,
          badgeColor: '#000',
          sourceRepoIds: ['r'],
          createdAt: 1,
          updatedAt: 1
        }
      ],
      repos: [
        {
          id: 'r',
          path: `C:\\src\\${PROJECT}`,
          displayName: PROJECT,
          badgeColor: '#000',
          addedAt: 1
        }
      ],
      // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: the card reads only id and the WSL deployment's distro
      runtimeEnvironments: [
        { id: 'wsl-env', orcadDeployment: { kind: 'wsl', distro: DISTRO } }
      ] as unknown as AppState['runtimeEnvironments'],
      addRepoPath: async (path) => ({
        id: 'host-r',
        path,
        displayName: PROJECT,
        badgeColor: '#000',
        addedAt: 2
      }),
      updateSettingsOrThrow: async () => {}
    },
    render: () => <div className="bg-worktree-sidebar pt-2">{render()}</div>,
    interact: async (frame) => {
      await i18n.changeLanguage(await loadRendererUiLanguage(language))
      await nextFrame()
      if (step !== 'ask') {
        await clickButton(frame, 'Keep on C:')
      }
      if (step === 'added') {
        await clickButton(frame, 'Confirm')
      }
      assertNothingOverflows(frame)
    }
  })
}

const project = (runsWindowsGit = false): ReactNode => (
  <WslDriveRuntimeProjectAsk
    ask={{
      projectId: 'p',
      displayName: PROJECT,
      distro: DISTRO,
      cloneUrl: null,
      hasWslFolder: false,
      otherDistro: null,
      runsWindowsGit
    }}
    onReviewing={() => {}}
  />
)
const move = (): ReactNode => <WslBridgeMovePromptCard prompt={{ distro: DISTRO, projects: 12 }} />
const removal = (): ReactNode => (
  <WslBridgeRemovalNoticeCard notice={{ distro: DISTRO, key: 'k', projects: 3, cohort: 'wsl1' }} />
)

export const projectNarrow = card(MIN_SIDEBAR_WIDTH, () => project())
export const projectNarrowGerman = card(MIN_SIDEBAR_WIDTH, () => project(), { language: 'de' })
export const projectWide = card(WIDE, () => project())
export const mixedNarrow = card(MIN_SIDEBAR_WIDTH, () => project(true))
export const mixedWide = card(WIDE, () => project(true))
export const confirmNarrow = card(MIN_SIDEBAR_WIDTH, () => project(), { step: 'confirm' })
export const confirmWide = card(WIDE, () => project(), { step: 'confirm' })
export const addedNarrow = card(MIN_SIDEBAR_WIDTH, () => project(), { step: 'added' })
export const moveNarrow = card(MIN_SIDEBAR_WIDTH, move)
export const moveNarrowRussian = card(MIN_SIDEBAR_WIDTH, move, { language: 'ru' })
export const moveWide = card(WIDE, move)
export const removalNarrow = card(MIN_SIDEBAR_WIDTH, removal)
