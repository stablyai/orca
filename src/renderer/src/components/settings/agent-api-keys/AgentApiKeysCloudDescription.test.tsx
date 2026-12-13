// @vitest-environment happy-dom
import { cleanup, render } from '@testing-library/react'
import { afterEach, describe, expect, it } from 'vitest'
import { AgentApiKeysCloudDescription } from './AgentApiKeysCloudDescription'

describe('AgentApiKeysCloudDescription', () => {
  afterEach(cleanup)

  it('says the page holds this computer’s keys and, below, Orca Cloud’s', () => {
    const { container } = render(<AgentApiKeysCloudDescription />)
    expect(container.textContent).toBe(
      'Keys for this computer and your SSH and paired hosts, and below, the keys Orca Cloud gives agents in cloud workspaces.'
    )
  })
})
