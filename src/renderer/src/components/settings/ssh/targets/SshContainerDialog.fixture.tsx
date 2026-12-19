import { defineFixture } from '../../../../component-fixtures/component-fixture'
import { SshContainerDialog } from './SshContainerDialog'

export const running = defineFixture({
  width: 720,
  setup() {
    window.api.ssh.listContainers = async () => [
      {
        id: 'a'.repeat(64),
        name: 'project-dev',
        runtime: 'docker',
        image: 'node:22',
        status: 'Up 3 hours'
      },
      {
        id: 'b'.repeat(64),
        name: 'backend',
        runtime: 'podman',
        image: 'python:3',
        status: 'Up 1 hour'
      }
    ]
  },
  async interact() {
    const paint = () => new Promise<void>((resolve) => requestAnimationFrame(() => resolve()))
    const trigger = document.querySelector<HTMLElement>('[role="combobox"]')
    trigger?.dispatchEvent(new KeyboardEvent('keydown', { key: 'ArrowDown', bubbles: true }))
    await paint()
    document.querySelector<HTMLElement>('[role="option"]')?.click()
    await paint()
    const input = document.querySelector<HTMLInputElement>('input[placeholder="/workspace"]')
    if (input) {
      Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value')?.set?.call(
        input,
        '/workspace/project'
      )
      input.dispatchEvent(new Event('input', { bubbles: true }))
    }
  },
  render: () => (
    <SshContainerDialog
      target={{ id: 'demo', label: 'Linux Dev', username: 'dev', host: 'example.test', port: 22 }}
      onClose={() => {}}
    />
  )
})
