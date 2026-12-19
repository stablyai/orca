import { useEffect } from 'react'
import { toast } from 'sonner'
import { useAppStore } from '@/store'
import { Toaster } from '@/components/ui/sonner'
import type { OpenShellAccessRequestList } from '../../../../shared/remote-runtime/openshell/openshell-access-requests'
import { defineFixture } from '../../component-fixtures/component-fixture'
import { registerOpenShellAccessRequestNotifier } from './openshell-access-request-notifier'

const LIVE_TOAST = '[data-sonner-toast]:not([data-removed="true"])'

const pending: OpenShellAccessRequestList = {
  hasSandboxes: true,
  errors: [],
  requests: [
    {
      runtimeId: 'fixture-runtime',
      sandboxName: 'orca-3f9a1c2b7d4e',
      workspaceName: 'fix-login-redirect',
      rules: [
        {
          chunkId: 'c0ffee01-0000-4000-8000-000000000001',
          status: 'pending',
          rule: 'allow_registry_npmjs_org_443',
          endpoints: 'registry.npmjs.org:443 [L4]',
          binaries: '/usr/local/bin/node',
          rationale: 'npm install was blocked while resolving dependencies.',
          findings: []
        },
        {
          chunkId: 'c0ffee01-0000-4000-8000-000000000002',
          status: 'pending',
          rule: 'allow_github_com_443',
          endpoints: 'github.com:443 [L4]',
          binaries: '/usr/bin/git',
          rationale: 'git fetch origin was blocked.',
          // Flagged rules get Review only, no Approve.
          findings: ['Grants write-capable access to a code host.']
        }
      ]
    }
  ]
}

function ToastStage(): React.JSX.Element {
  useEffect(() => {
    const unsubs: (() => void)[] = []
    registerOpenShellAccessRequestNotifier(unsubs)
    return () => {
      for (const unsub of unsubs) {
        unsub()
      }
      toast.dismiss()
    }
  }, [])
  // A transform makes this frame the toaster's fixed-position containing block, like a window.
  return (
    <div className="relative h-[300px] w-[600px] [transform:translateZ(0)]">
      <Toaster
        closeButton
        expand
        toastOptions={{ className: 'font-sans text-sm', duration: Number.POSITIVE_INFINITY }}
      />
    </div>
  )
}

export const accessRequestToasts = defineFixture({
  width: 600,
  setup: () => {
    useAppStore.setState((state) => ({
      settings: state.settings && {
        ...state.settings,
        openShell: { enabled: true, image: '', gateway: '', policyPath: '', providers: '' }
      }
    }))
    Object.assign(window.api, {
      ephemeralVm: {
        ...window.api.ephemeralVm,
        listOpenShellAccessRequests: async () => pending,
        decideOpenShellAccessRequest: async () => ({ ok: true }),
        onRuntimesChanged: () => () => {}
      }
    })
  },
  render: () => <ToastStage />,
  interact: async () => {
    const deadline = performance.now() + 3000
    while (document.querySelectorAll(LIVE_TOAST).length < 2) {
      if (performance.now() > deadline) {
        throw new Error('Timed out waiting for the access-request toasts')
      }
      await new Promise((resolve) => setTimeout(resolve, 50))
    }
    await new Promise((resolve) => setTimeout(resolve, 500))
  }
})
