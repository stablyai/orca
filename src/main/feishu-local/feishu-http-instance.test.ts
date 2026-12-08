import { Agent } from 'node:https'
import { defaultHttpInstance } from '@larksuiteoapi/node-sdk'
import { afterEach, describe, expect, it } from 'vitest'
import {
  createFeishuTransportHttpInstance,
  FEISHU_TRUSTED_HTTPS_AGENT
} from './feishu-http-instance'

describe('createFeishuTransportHttpInstance', () => {
  const original = defaultHttpInstance.defaults.httpsAgent

  afterEach(() => {
    defaultHttpInstance.defaults.httpsAgent = original
  })

  it('overrides an inherited httpsAgent with the explicit default-trust agent', () => {
    const marker = new Agent({ keepAlive: false })
    defaultHttpInstance.defaults.httpsAgent = marker

    const instance = createFeishuTransportHttpInstance(
      defaultHttpInstance,
      new AbortController().signal
    )

    expect(instance.defaults.httpsAgent).not.toBe(marker)
    expect(instance.defaults.httpsAgent).toBe(FEISHU_TRUSTED_HTTPS_AGENT)
    expect(FEISHU_TRUSTED_HTTPS_AGENT.options.ca).toBeUndefined()
    expect(instance.defaults.timeout).toBe(20_000)
    expect(instance.defaults.maxRedirects).toBe(0)
    expect(instance.defaults.maxContentLength).toBe(1024 * 1024)
  })
})
