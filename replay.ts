import {slack} from './slack'
export async function replay(log){
 for(const mode of ['mirror','adopted'])for(const schedule of [true,false])await slack(mode,schedule,log)
}
