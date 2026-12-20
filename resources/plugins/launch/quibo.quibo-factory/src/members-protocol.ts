export type MemberRole = 'owner' | 'admin' | 'member' | 'viewer' | 'cloud-runner'

export type MemberSummary = { id: string; name: string; role: MemberRole }

export type MembersView = {
  organisation: string | null
  members: MemberSummary[]
  error: string | null
  sample?: boolean
}

export type MemberChange =
  | { action: 'add'; name: string; role: MemberRole }
  | { action: 'setRole'; id: string; role: MemberRole }
  | { action: 'remove'; id: string }

declare module 'orca' {
  // oxlint-disable-next-line typescript/consistent-type-definitions -- declaration merging requires an interface
  interface PluginRequests {
    members: { input: null; output: MembersView }
    memberSave: {
      input: MemberChange & { organisation: string }
      output: { error: string | null }
    }
  }
}
