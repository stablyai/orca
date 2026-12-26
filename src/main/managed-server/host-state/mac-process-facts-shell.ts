/** Shell for a Mac, which has no /proc. Sets `m`, the memory in MB as Activity Monitor counts it, and `u`, the age in minutes, of `$p`. */
export const MAC_PROCESS_FACTS_SH = [
  `m=$(/usr/bin/top -l 1 -pid "$p" -stats pid,mem | awk -v p="$p" '$1==p{n=$2+0; if($2~/G/)n*=1024; if($2~/K/)n/=1024; print int(n)}');`,
  // ps prints the age as [[days-]hours:]minutes:seconds.
  `u=$(/bin/ps -o etime= -p "$p" | awk '{n=split($1,a,/[-:]/); s=0; k=1; for(i=n;i>0;i--){s+=a[i]*k; k*=i>n-2?60:24} print int(s/60)}');`,
  `[ -n "$m" ] && [ -n "$u" ] || exit 1;`
].join(' ')
