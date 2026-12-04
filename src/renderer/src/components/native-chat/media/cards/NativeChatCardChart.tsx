// A card's bar, line or pie chart in Orca's chart colors. Screen readers get the numbers as a table.

import {
  orcaUiChartGeometry,
  orcaUiChartInput,
  orcaUiChartValueText
} from '../../../../../../shared/native-chat/cards/orca-ui-chart-geometry'
import { resolveOrcaUiString } from '../../../../../../shared/native-chat/cards/orca-ui-resolve'
import type { NativeChatCardNodeProps } from './native-chat-card-render-context'

const color = (series: number): string => `var(--chart-${(series % 5) + 1})`

export function NativeChatCardChart({
  component,
  scope
}: NativeChatCardNodeProps): React.JSX.Element {
  const input = orcaUiChartInput(component, scope)
  const geometry = orcaUiChartGeometry(input)
  const title = component.title === undefined ? '' : resolveOrcaUiString(component.title, scope)
  const value = (n: number) => orcaUiChartValueText(component, n)
  const pie = input.chartType === 'pie'
  const legend = pie
    ? input.labels.map((label, index) => ({ label, series: index % 5 }))
    : input.series.map((series, index) => ({ label: series.label, series: index }))
  const tip = (series: number, index: number): string => {
    const label = input.labels[index] ?? ''
    const named = pie ? '' : input.series[series]?.label
    return `${label}${named ? ` · ${named}` : ''}: ${value(input.series[pie ? 0 : series]?.values[index] ?? 0)}`
  }
  return (
    <figure className="m-0 flex min-w-0 flex-col gap-1.5">
      {title ? (
        <figcaption className="text-xs font-medium text-muted-foreground">{title}</figcaption>
      ) : null}
      <svg
        viewBox={`0 0 ${geometry.width} ${geometry.height}`}
        className="h-auto w-full max-w-120"
        aria-hidden
        role="presentation"
      >
        {geometry.ticks.map((tick) => (
          <g key={tick.value}>
            <line
              x1={geometry.plot.left}
              x2={geometry.plot.right}
              y1={tick.y}
              y2={tick.y}
              stroke="var(--border)"
              strokeWidth={0.5}
            />
            <text
              x={geometry.plot.left - 4}
              y={tick.y + 3}
              textAnchor="end"
              fontSize={9}
              fill="var(--muted-foreground)"
            >
              {value(tick.value)}
            </text>
          </g>
        ))}
        {geometry.marks.map((mark, index) => {
          switch (mark.kind) {
            case 'rect':
              return (
                <rect
                  key={index}
                  x={mark.x}
                  y={mark.y}
                  width={mark.width}
                  height={mark.height}
                  rx={1.5}
                  fill={color(mark.series)}
                >
                  <title>{tip(mark.series, mark.index)}</title>
                </rect>
              )
            case 'line':
              return (
                <path
                  key={index}
                  d={mark.d}
                  fill="none"
                  stroke={color(mark.series)}
                  strokeWidth={2}
                  strokeLinejoin="round"
                />
              )
            case 'dot':
              return (
                <circle key={index} cx={mark.cx} cy={mark.cy} r={2.5} fill={color(mark.series)}>
                  <title>{tip(mark.series, mark.index)}</title>
                </circle>
              )
            case 'slice':
              return (
                <path
                  key={index}
                  d={mark.d}
                  fill={color(mark.series)}
                  stroke="var(--card)"
                  strokeWidth={1}
                >
                  <title>{tip(0, mark.index)}</title>
                </path>
              )
          }
        })}
        {geometry.categories.map((category, index) => (
          <text
            key={index}
            x={category.x}
            y={geometry.height - 8}
            textAnchor="middle"
            fontSize={9}
            fill="var(--muted-foreground)"
          >
            {category.label.length > 12 ? `${category.label.slice(0, 11)}…` : category.label}
          </text>
        ))}
      </svg>
      {legend.length > 1 || pie ? (
        <div className="flex flex-wrap gap-x-3 gap-y-1 text-xs text-muted-foreground" aria-hidden>
          {legend.map((entry, index) => (
            <span key={index} className="inline-flex items-center gap-1.5">
              <span className="size-2 rounded-sm" style={{ background: color(entry.series) }} />
              {entry.label}
            </span>
          ))}
        </div>
      ) : null}
      <table className="sr-only">
        {title ? <caption>{title}</caption> : null}
        <thead>
          <tr>
            <th scope="col" />
            {input.series.slice(0, pie ? 1 : 5).map((series, index) => (
              <th key={index} scope="col">
                {series.label}
              </th>
            ))}
          </tr>
        </thead>
        <tbody>
          {input.labels.map((label, row) => (
            <tr key={row}>
              <th scope="row">{label}</th>
              {input.series.slice(0, pie ? 1 : 5).map((series, index) => (
                <td key={index}>{value(series.values[row] ?? 0)}</td>
              ))}
            </tr>
          ))}
        </tbody>
      </table>
    </figure>
  )
}
