/** Input for saving a Project secret binding on this host. */
export type SetProjectSecretBindingInput =
  | {
      projectId: string
      name: string
      kind: 'host-vault'
      literalValue: string
    }
  | {
      projectId: string
      name: string
      kind: 'aws-secrets-manager'
      secretId: string
      jsonKey?: string
      region?: string
      profile?: string
    }
  | {
      projectId: string
      name: string
      kind: 'onepassword'
      reference: string
      account?: string
    }
  | {
      projectId: string
      name: string
      kind: 'host-env'
      envVarName: string
    }
