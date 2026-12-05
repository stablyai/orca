import { Agent } from 'node:https'
import { defaultHttpInstance, registerApp } from '@larksuiteoapi/node-sdk'
import { mergeSystemCa } from './feishu-system-ca'

export type FeishuQrRegisterOptions = Parameters<typeof registerApp>[0]
export type FeishuQrRegisterResult = Awaited<ReturnType<typeof registerApp>>
export type FeishuQrRegister = typeof registerApp

type HttpsAgent = typeof defaultHttpInstance.defaults.httpsAgent

let active = 0
let previousAgent: HttpsAgent

/** The SDK posts registration through its shared instance, so lease the QR-only CA agent. */
function acquireRegistrationAgent(): () => void {
  if (active === 0) {
    previousAgent = defaultHttpInstance.defaults.httpsAgent
    const { ca } = mergeSystemCa()
    if (ca.length > 0) {
      defaultHttpInstance.defaults.httpsAgent = new Agent({ ca, keepAlive: true })
    }
  }
  active += 1
  let released = false
  return () => {
    if (released) {
      return
    }
    released = true
    active -= 1
    if (active === 0) {
      defaultHttpInstance.defaults.httpsAgent = previousAgent
    }
  }
}

export const registerFeishuApp: FeishuQrRegister = async (options) => {
  const release = acquireRegistrationAgent()
  try {
    return await registerApp(options)
  } finally {
    release()
  }
}
