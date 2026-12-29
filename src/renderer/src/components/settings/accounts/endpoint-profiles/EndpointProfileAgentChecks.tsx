import type {
  EndpointProfileAgent,
  EndpointProfileProtocol
} from '#shared/endpoint-profiles/endpoint-profile-types'
import { endpointProfileAgentsFor } from '#shared/endpoint-profiles/endpoint-profile-presets'
import { Checkbox } from '../../../ui/checkbox'
import { useEndpointProfileAgentLabel } from './endpoint-profile-labels'

export function EndpointProfileAgentChecks({
  protocol,
  value,
  disabled,
  onChange
}: {
  protocol: EndpointProfileProtocol
  value: EndpointProfileAgent[]
  disabled: boolean
  onChange: (next: EndpointProfileAgent[]) => void
}): React.JSX.Element {
  const agentLabel = useEndpointProfileAgentLabel()
  return (
    <div className="flex flex-wrap gap-x-4 gap-y-1.5">
      {endpointProfileAgentsFor(protocol).map((agent) => (
        <label key={agent} className="flex items-center gap-2 text-sm">
          <Checkbox
            checked={value.includes(agent)}
            disabled={disabled}
            onCheckedChange={(checked) =>
              onChange(checked === true ? [...value, agent] : value.filter((a) => a !== agent))
            }
          />
          {agentLabel(agent)}
        </label>
      ))}
    </div>
  )
}
