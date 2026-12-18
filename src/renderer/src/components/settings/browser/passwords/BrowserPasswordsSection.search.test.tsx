// @vitest-environment happy-dom
import { cleanup, render, screen } from '@testing-library/react'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { useAppStore } from '@/store/index'
import { ConfirmationDialogProvider } from '@/components/dismiss/confirmation/confirmation-dialog'
import { BrowserPasswordsSection } from './BrowserPasswordsSection'

const initialStore = useAppStore.getState()

afterEach(() => {
  cleanup()
  vi.unstubAllGlobals()
  useAppStore.setState(initialStore, true)
})

describe('BrowserPasswordsSection search', () => {
  it.each(['Offer to save passwords', 'Ask for Touch ID before filling'])(
    'shows the group when searching the switch name "%s"',
    (name) => {
      const pending = (): Promise<never> => new Promise(() => {})
      vi.stubGlobal('api', {
        ...window.api,
        browserPasswords: { getStatus: pending, list: pending, listNever: pending }
      })
      useAppStore.setState({ settingsSearchQuery: name })

      render(
        <ConfirmationDialogProvider>
          <BrowserPasswordsSection
            browserProfileId="default"
            profileLabel="Default"
            settings={{}}
            updateSettings={() => {}}
          />
        </ConfirmationDialogProvider>
      )

      expect(screen.getByText(name)).toBeTruthy()
    }
  )
})
