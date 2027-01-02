import type { PreflightStatus } from '#shared/rpc-contract/preflight/preflight-rpc-results'
import { useAppStore } from '@/store'
import { defineFixture, type ComponentFixture } from '../../../component-fixtures/component-fixture'
import Landing from './Landing'

function statusWithGit(git: PreflightStatus['git']): PreflightStatus {
  return { git, gh: { installed: true, authenticated: true } }
}

function setEnglishUi(): void {
  const settings = useAppStore.getState().settings
  if (settings) {
    useAppStore.setState({ settings: { ...settings, uiLanguage: 'en' } })
  }
}

const landingWithGit = (git: PreflightStatus['git']): ComponentFixture =>
  defineFixture({
    width: 760,
    setup: setEnglishUi,
    store: {
      preflightStatus: statusWithGit(git),
      preflightStatusChecked: true,
      refreshPreflightStatus: async () => {}
    },
    render: () => (
      <div className="relative h-[600px]">
        <Landing />
      </div>
    )
  })

export const gitTooOld = landingWithGit({
  installed: true,
  version: '2.23.0',
  path: '/usr/local/bin/git'
})

export const gitSupported = landingWithGit({
  installed: true,
  version: '2.43.0',
  path: '/usr/local/bin/git'
})
