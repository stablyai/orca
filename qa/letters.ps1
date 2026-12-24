param([string]$l='R')
# what each Windows API says about a drive letter; opens nothing
Add-Type -Namespace Q -Name N -MemberDefinition '[DllImport("mpr.dll",CharSet=CharSet.Unicode)] public static extern int WNetGetConnection(string a,System.Text.StringBuilder b,ref int n); [DllImport("kernel32.dll",CharSet=CharSet.Unicode)] public static extern int QueryDosDevice(string a,System.Text.StringBuilder b,int n);'
$b=[Text.StringBuilder]::new(1024);$n=1024;$rc=[Q.N]::WNetGetConnection("${l}:",$b,[ref]$n)
$d=[Text.StringBuilder]::new(2048);[void][Q.N]::QueryDosDevice("${l}:",$d,2048)
$e=(New-Object -ComObject WScript.Network).EnumNetworkDrives();$p=@();for($i=0;$i -lt $e.Count();$i+=2){$p+="$($e.Item($i))=$($e.Item($i+1))"}
"WNetGetConnection rc=$rc [$b] | device [$d] | EnumNetworkDrives [$($p -join ' ; ')] | saved [$((Get-ChildItem HKCU:\Network -EA 0 | % PSChildName) -join ',')]"
