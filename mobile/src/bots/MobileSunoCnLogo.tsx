import { useId } from 'react'
import Svg, { Defs, G, LinearGradient, Path, Rect, Stop } from 'react-native-svg'

/** Suno.cn's official rounded-square brand mark (suno.cn/home/images/brand-logo.svg). */
export function MobileSunoCnLogo({ size = 20 }: { size?: number }) {
  const id = useId().replace(/[^a-zA-Z0-9_-]/g, '')
  const bg = `sunoBg-${id}`
  const goldTop = `sunoGoldTop-${id}`
  const goldBottom = `sunoGoldBottom-${id}`
  const rim = `sunoRim-${id}`
  return (
    <Svg width={size} height={size} viewBox="0 0 64 64" fill="none">
      <Defs>
        <LinearGradient id={bg} x1={8} y1={0} x2={56} y2={64} gradientUnits="userSpaceOnUse">
          <Stop offset={0} stopColor="#252a33" />
          <Stop offset={1} stopColor="#15181e" />
        </LinearGradient>
        <LinearGradient id={goldTop} x1={8} y1={7} x2={32} y2={23} gradientUnits="userSpaceOnUse">
          <Stop offset={0} stopColor="#f5e2b5" />
          <Stop offset={0.65} stopColor="#d2ad68" />
          <Stop offset={1} stopColor="#b68c44" />
        </LinearGradient>
        <LinearGradient
          id={goldBottom}
          x1={55}
          y1={47}
          x2={31}
          y2={32}
          gradientUnits="userSpaceOnUse"
        >
          <Stop offset={0} stopColor="#e3c27d" />
          <Stop offset={0.55} stopColor="#c49a4e" />
          <Stop offset={1} stopColor="#98712e" />
        </LinearGradient>
        <LinearGradient id={rim} x1={32} y1={1} x2={32} y2={63} gradientUnits="userSpaceOnUse">
          <Stop offset={0} stopColor="#f5e2b5" stopOpacity={0.32} />
          <Stop offset={1} stopColor="#d2ad68" stopOpacity={0.14} />
        </LinearGradient>
      </Defs>
      <Rect x={0} y={0} width={64} height={64} rx={17} fill={`url(#${bg})`} />
      <Rect x={1} y={1} width={62} height={62} rx={16} stroke={`url(#${rim})`} strokeWidth={1.5} />
      <G transform="translate(9.6, 9.6) scale(1.12)">
        <Path
          d="M8.350183120940878,14.567540123162843C8.348813764100878,14.741356323162842,8.359478667400879,14.915908323162842,8.379178576400879,15.088610123162841Q8.912432308400879,19.763445523162844,12.336093198400878,21.44586652316284C13.960403398400878,22.24406752316284,15.86268619840088,21.666037523162842,17.339355498400877,20.619632523162842L30.692223798400878,11.157448723162842C31.26154379840088,10.754012123162841,31.599896798400877,10.099558123162842,31.599896798400877,9.401783023162842C31.599896798400877,8.213385763162842,30.637913798400877,7.249999523162842,29.44951679840088,7.249999523162842L15.038609498400879,7.249999523162842C13.31657789840088,7.249999523162842,8.392703630400879,9.170293223162842,8.350183120940878,14.567540123162843Z"
          fill={`url(#${goldTop})`}
        />
        <Path
          d="M31.60016976950045,40.06754012316284C31.59880041266045,40.24135632316284,31.60946531596045,40.41590832316284,31.62916522496045,40.588610123162844Q32.16241895696045,45.263445523162844,35.58607984696045,46.94586652316284C37.21039004696045,47.74406752316284,39.11267284696045,47.16603752316284,40.58934214696045,46.11963252316284L53.942210446960445,36.657448723162844C54.51153044696045,36.254012123162845,54.84988344696045,35.59955812316284,54.84988344696045,34.90178302316284C54.84988344696045,33.71338576316284,53.887900446960444,32.74999952316284,52.69950344696045,32.74999952316284L38.28859614696045,32.74999952316284C36.56656454696045,32.74999952316284,31.642690278960448,34.670293223162844,31.60016976950045,40.06754012316284Z"
          fill={`url(#${goldBottom})`}
          transform="matrix(-1,0,0,-1,63.1999568939209,65.49999904632568)"
        />
      </G>
    </Svg>
  )
}
