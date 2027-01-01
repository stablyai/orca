import { getDefaultSettings } from '#shared/orca-profiles/constants'
import type { WslHostAddProgress } from '#shared/remote-runtime/wsl-hosts/wsl-host-types'
import { wslHostNodeDownloadText } from '#shared/remote-runtime/wsl-hosts/wsl-host-failure-copy'
import { defineFixture } from '../../../component-fixtures/component-fixture'
import { WslBridgeMovePromptCard } from './WslBridgeMovePrompts'

const DISTRO = 'Ubuntu'

function downloading(totalBytes: number | null) {
  let report: ((progress: WslHostAddProgress) => void) | null = null
  const { text, code, params } = wslHostNodeDownloadText(totalBytes)
  return defineFixture({
    width: 280,
    store: {
      runtimeEnvironments: [],
      settings: { ...getDefaultSettings('/home/me'), experimentalWslHosts: true }
    },
    setup: () => {
      report = null
      Object.assign(window.api.runtimeEnvironments, {
        wslHosts: {
          add: () => new Promise(() => {}),
          onAddProgress: (callback: (progress: WslHostAddProgress) => void) => {
            report = callback
            return () => {}
          }
        }
      })
    },
    interact: async (frame) => {
      frame.querySelector('button')?.click()
      while (!report) {
        await new Promise((resolve) => setTimeout(resolve, 10))
      }
      report({
        distro: DISTRO,
        stage: 'installing-server',
        detail: text,
        detailCode: code,
        ...(params ? { detailParams: params } : {})
      })
    },
    render: () => <WslBridgeMovePromptCard prompt={{ distro: DISTRO, projects: 3 }} />
  })
}

export const downloadingNode = downloading(57_600_000)
export const downloadingNodeUnknownSize = downloading(null)

const afterNotNow = (wslBridgeOffline: boolean, projects: number, distro = DISTRO) =>
  defineFixture({
    width: 280,
    store: { wslBridgeOffline },
    render: () => <WslBridgeMovePromptCard prompt={{ distro, projects, askedBefore: true }} />
  })
export const afterNotNowLapsed = afterNotNow(false, 3)
export const afterNotNowLapsedOffline = afterNotNow(true, 1, 'Ubuntu 24.04 company image')
